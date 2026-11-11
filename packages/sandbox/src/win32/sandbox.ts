/**
 * Windows ACL 写隔离后端：受限令牌 + 能力 SID 目录授予 + 可选 Low 完整性 + kill-on-close Job。
 * 移植自 DSH `sandbox-windows-acl/src/index.ts`（MIT，DSH-003）。
 *
 * 边界（与 DSH 一致，必须如实标注 partial）：
 *  - 只限制写；读取、网络、进程可见性不受限；
 *  - 控制台隔离不可用，子进程共享宿主控制台；
 *  - 目录必须由当前用户拥有才可设置强制完整性标签；否则显式降级为 DACL-only（`acl-partial`），
 *    不静默跳过；
 *  - 工作区 ACE 是**常驻**的（跨会话复用缓存），dispose 不撤销；临时目录 ACE 可撤销。
 */

import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { grantWrite, revokeWrite, type IntegrityLevel } from './acl.js'
import { AclUnavailableError, Win32Error } from './errors.js'
import {
  allocPtrSlot,
  decodePtr,
  freeNative,
  loadWin32Bindings,
  throwLastError,
  type NativePtr,
  type Win32Bindings,
} from './ffi.js'
import { drainPipe, resolveExecutable, spawnRestricted, waitForExit } from './process.js'
import * as abi from './abi.js'
import { createRestrictedToken, findLogonSid, makeWellKnownSid, openCurrentProcessToken, restrictTokenIntegrity, setTokenDefaultDaclGrant } from './token.js'
import { tempWriteSid, workspaceWriteSid } from './workspace-sid.js'

export type AclMode = 'read-only' | 'workspace-write'

export interface AclSandboxOptions {
  workspaceRoot: string
  mode: AclMode
  /** 'auto'：先试 Low 完整性，目录不允许设置标签时显式降级为 'none'。 */
  integrity?: IntegrityLevel | 'auto'
  timeoutMs?: number
  outputCapBytes?: number
}

export interface AclRunOptions {
  timeoutMs?: number
  outputCapBytes?: number
  signal?: AbortSignal
  /** 已解析的可信绝对路径；缺省时按调用方 PATH 解析（直接使用 AclSandbox 的兼容路径）。 */
  executable?: string
}

export interface AclRunResult {
  exitCode: number
  stdout: string
  stderr: string
  timedOut: boolean
  truncated: boolean
  aborted: boolean
}

const DEFAULT_TIMEOUT_MS = 30_000
const DEFAULT_OUTPUT_CAP = 64 * 1024
/** 子进程退出后等待管道 EOF 的宽限窗口。 */
const PIPE_GRACE_MS = 250

/** 真正执行 ACL 限制的状态；调用方据此在 UI/日志标注。 */
export interface AclEnforcement {
  mode: AclMode
  integrity: IntegrityLevel
  level: 'acl' | 'acl-partial'
  reasons: string[]
}

function parseSid(api: Win32Bindings, sid: string): NativePtr {
  const slot = allocPtrSlot()
  try {
    if (api.convertStringSidToSidW(sid, slot) === 0) throwLastError(api, 'ConvertStringSidToSidW', sid)
    const parsed = decodePtr(slot)
    if (parsed === null) throw new Error(`ConvertStringSidToSidW 返回空 SID：${sid}`)
    return parsed
  } finally {
    freeNative(slot)
  }
}

function freeBestEffort(api: Win32Bindings, pointers: NativePtr[]): void {
  for (const pointer of pointers.splice(0)) {
    try {
      api.localFree(pointer)
    } catch {
      // 清理失败不掩盖主错误
    }
  }
}

export class AclSandbox {
  readonly mode: AclMode
  readonly integrity: IntegrityLevel
  readonly enforcement: AclEnforcement
  readonly workspaceRoot: string
  private readonly api: Win32Bindings
  private readonly token: NativePtr
  private readonly tempDir: string
  private readonly tempGranted: boolean
  private readonly tempSidPtr: NativePtr | undefined
  private readonly allocations: NativePtr[]
  private readonly timeoutMs: number
  private readonly outputCapBytes: number
  private disposed = false

  private constructor(state: {
    api: Win32Bindings
    token: NativePtr
    mode: AclMode
    integrity: IntegrityLevel
    workspaceRoot: string
    tempDir: string
    tempGranted: boolean
    tempSidPtr: NativePtr | undefined
    allocations: NativePtr[]
    timeoutMs: number
    outputCapBytes: number
    reasons: string[]
  }) {
    this.api = state.api
    this.token = state.token
    this.mode = state.mode
    this.integrity = state.integrity
    this.workspaceRoot = state.workspaceRoot
    this.tempDir = state.tempDir
    this.tempGranted = state.tempGranted
    this.tempSidPtr = state.tempSidPtr
    this.allocations = state.allocations
    this.timeoutMs = state.timeoutMs
    this.outputCapBytes = state.outputCapBytes
    this.enforcement = {
      mode: state.mode,
      integrity: state.integrity,
      level: state.integrity === 'low' ? 'acl' : 'acl-partial',
      reasons: state.reasons,
    }
  }

  static create(options: AclSandboxOptions): AclSandbox {
    const api = loadWin32Bindings()
    const workspaceRoot = realpathSync.native(options.workspaceRoot)
    if (!statSync(workspaceRoot).isDirectory()) {
      throw new AclUnavailableError('token', `工作区不是目录：${workspaceRoot}`)
    }
    const requested = options.integrity ?? 'auto'
    let integrity: IntegrityLevel = requested === 'auto' ? 'low' : requested
    const reasons: string[] = []
    const allocations: NativePtr[] = []
    let currentToken: NativePtr | undefined
    let restrictedToken: NativePtr | undefined
    let tempDir: string | undefined
    let tempGranted = false
    let workspaceSidPtr: NativePtr | undefined
    let tempSidPtr: NativePtr | undefined
    let worldSid: NativePtr | undefined
    let lowLabelSid: NativePtr | undefined

    try {
      worldSid = makeWellKnownSid(api, abi.WinWorldSid)
      allocations.push(worldSid)
      if (options.mode === 'workspace-write') {
        workspaceSidPtr = parseSid(api, workspaceWriteSid(workspaceRoot))
        allocations.push(workspaceSidPtr)
      }
      if (integrity === 'low') {
        lowLabelSid = makeWellKnownSid(api, abi.WinLowLabelSid)
        allocations.push(lowLabelSid)
      }

      tempDir = realpathSync.native(mkdtempSync(join(tmpdir(), 'mcustudio-acl-')))
      if (options.mode === 'workspace-write') {
        tempSidPtr = parseSid(api, tempWriteSid(tempDir))
        allocations.push(tempSidPtr)
      }

      if (options.mode === 'workspace-write' && workspaceSidPtr !== undefined && tempSidPtr !== undefined) {
        const applyGrants = (level: IntegrityLevel): void => {
          const grantOptions = level === 'low'
            ? { integrity: level, lowLabelSid: lowLabelSid as NativePtr }
            : { integrity: level }
          grantWrite(api, workspaceRoot, workspaceSidPtr as NativePtr, worldSid as NativePtr, grantOptions)
          grantWrite(api, tempDir as string, tempSidPtr as NativePtr, worldSid as NativePtr, grantOptions)
        }
        try {
          applyGrants(integrity)
        } catch (error) {
          const labelDenied = error instanceof Win32Error
            && error.api === 'SetNamedSecurityInfoW'
            && error.win32Code === abi.ERROR_ACCESS_DENIED
          if (requested === 'auto' && integrity === 'low' && labelDenied) {
            integrity = 'none'
            reasons.push('integrity-label-denied: 目录非当前用户所有或缺 WRITE_OWNER/SeRelabelPrivilege，已降级为 DACL-only')
            applyGrants('none')
          } else {
            throw error
          }
        }
        tempGranted = true
      }

      currentToken = openCurrentProcessToken(api)
      const logonSid = findLogonSid(api, currentToken)
      allocations.push(logonSid)
      const writeSids = [workspaceSidPtr, tempSidPtr].filter((sid): sid is NativePtr => sid !== undefined)
      restrictedToken = createRestrictedToken(api, currentToken, logonSid, writeSids, { world: worldSid }, options.mode)
      if (integrity === 'low') {
        restrictTokenIntegrity(api, restrictedToken, lowLabelSid as NativePtr)
      }
      // 受限令牌新建对象（匿名管道等）时沿用默认 DACL；补 restricting SID，避免孙进程 spawn 被拒。
      setTokenDefaultDaclGrant(api, restrictedToken, tempSidPtr ?? workspaceSidPtr ?? worldSid)

      if (api.closeHandle(currentToken) === 0) throwLastError(api, 'CloseHandle', '当前进程令牌')
      currentToken = undefined

      return new AclSandbox({
        api,
        token: restrictedToken,
        mode: options.mode,
        integrity,
        workspaceRoot,
        tempDir,
        tempGranted,
        tempSidPtr,
        allocations,
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        outputCapBytes: options.outputCapBytes ?? DEFAULT_OUTPUT_CAP,
        reasons,
      })
    } catch (error) {
      if (currentToken !== undefined) api.closeHandle(currentToken)
      if (restrictedToken !== undefined) api.closeHandle(restrictedToken)
      if (tempGranted && tempDir !== undefined && tempSidPtr !== undefined) {
        try {
          revokeWrite(api, tempDir, tempSidPtr)
        } catch {
          // 清理失败不掩盖主错误
        }
      }
      freeBestEffort(api, allocations)
      if (tempDir !== undefined) {
        try {
          rmSync(tempDir, { recursive: true, force: true })
        } catch {
          // 目录可能仍被句柄占用；留给系统临时目录清理
        }
      }
      throw error instanceof AclUnavailableError ? error : new AclUnavailableError('token', error instanceof Error ? error.message : String(error), { cause: error })
    }
  }

  async run(command: string, args: readonly string[] = [], options: AclRunOptions = {}): Promise<AclRunResult> {
    if (this.disposed) throw new Error('AclSandbox 已 dispose')
    const pathEnv = process.env.PATH ?? ''
    const applicationName = options.executable ?? resolveExecutable(command, pathEnv)
    if (applicationName === undefined) {
      throw new AclUnavailableError('token', `命令不在 PATH 中：${command}`)
    }
    const cap = options.outputCapBytes ?? this.outputCapBytes
    const child = spawnRestricted(this.api, this.token, {
      applicationName,
      command,
      args,
      cwd: this.workspaceRoot,
      env: {
        PATH: pathEnv,
        SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
        SystemDrive: process.env.SystemDrive ?? 'C:',
        TEMP: this.tempDir,
        TMP: this.tempDir,
        COMSPEC: process.env.COMSPEC ?? 'C:\\Windows\\System32\\cmd.exe',
      },
    })
    const drainStop = new AbortController()
    const stdoutPromise = drainPipe(this.api, child.stdoutRead, cap, drainStop.signal)
    const stderrPromise = drainPipe(this.api, child.stderrRead, cap, drainStop.signal)
    let exit: Awaited<ReturnType<typeof waitForExit>>
    try {
      exit = await waitForExit(this.api, child.process, child.job, {
        timeoutMs: options.timeoutMs ?? this.timeoutMs,
        ...options.signal === undefined ? {} : { signal: options.signal },
      })
    } catch (error) {
      // 等待失败时先停掉 drain，避免管道句柄悬挂。
      drainStop.abort()
      await Promise.allSettled([stdoutPromise, stderrPromise])
      throw error
    }
    // 子进程已退出：给管道一个宽限窗口，避免后台孙进程持有写端导致永远等不到 EOF。
    const grace = setTimeout(() => drainStop.abort(), PIPE_GRACE_MS)
    let stdout: string
    let stderr: string
    let truncated: boolean
    try {
      const [out, err] = await Promise.all([stdoutPromise, stderrPromise])
      stdout = out.data.toString('utf8')
      stderr = err.data.toString('utf8')
      truncated = out.truncated || err.truncated
    } finally {
      clearTimeout(grace)
    }
    return {
      exitCode: exit.exitCode,
      stdout,
      stderr,
      timedOut: exit.timedOut,
      truncated,
      aborted: exit.aborted,
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const failures: unknown[] = []
    if (this.tempGranted && this.tempSidPtr !== undefined) {
      try {
        revokeWrite(this.api, this.tempDir, this.tempSidPtr)
      } catch (error) {
        failures.push(error)
      }
    }
    try {
      if (this.api.closeHandle(this.token) === 0) throwLastError(this.api, 'CloseHandle', '受限令牌')
    } catch (error) {
      failures.push(error)
    }
    for (const pointer of this.allocations.splice(0)) {
      try {
        this.api.localFree(pointer)
      } catch (error) {
        failures.push(error)
      }
    }
    try {
      rmSync(this.tempDir, { recursive: true, force: true })
    } catch {
      // 临时目录清理失败不阻塞退出
    }
    if (failures.length > 0) {
      throw new AggregateError(failures, `AclSandbox dispose 有 ${failures.length} 项清理失败`)
    }
  }
}
