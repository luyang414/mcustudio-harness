import { createHash } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runOperationHost, type OperationHostHandle, type OperationHostPort } from '../src/service.ts'
import { BuildArchive } from '../src/build-archive.ts'
import { configDigestOf, type BuildConfigSnapshot } from '../src/config-snapshot.ts'
import type { BuildProcessFactory, BuildRequest, PreparedBuild } from '../src/build-scheduler.ts'
import type { InputMonitor, SealResult } from '../src/input-monitor.ts'

const roots: string[] = []
let lastBuildRequest: BuildRequest | undefined
const hosts: Array<{ handle: OperationHostHandle; port: TestPort }> = []

beforeEach(() => {
  lastBuildRequest = undefined
})

afterEach(async () => {
  for (const { handle, port } of hosts.splice(0)) {
    if (!port.closed) {
      port.send({ id: `shutdown-${Math.random()}`, method: 'shutdown' })
      await handle.done
    }
  }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

class TestPort implements OperationHostPort {
  readonly sent: unknown[] = []
  closed = false
  private listener: ((message: unknown) => void) | undefined

  constructor(
    private readonly onJobPrepared?: (operationId: string) => void,
    private readonly onJobReleased?: (operationId: string) => void,
  ) {}

  postMessage(message: unknown): void {
    this.sent.push(message)
    const record = message as Record<string, unknown>
    if (record['type'] === 'build-job-prepared' && typeof record['operationId'] === 'string') {
      const operationId = record['operationId']
      // 真实链路由主进程回执；探针在这里扮演同一步，验证挂起/交接之后才恢复的时序。
      setTimeout(() => this.onJobPrepared?.(operationId), 0)
    }
    if (record['type'] === 'build-job-released' && typeof record['operationId'] === 'string') {
      this.onJobReleased?.(record['operationId'])
    }
  }

  onMessage(listener: (message: unknown) => void): () => void {
    this.listener = listener
    return () => { this.listener = undefined }
  }

  send(message: unknown): void { this.listener?.(message) }

  reply(id: string): Record<string, unknown> {
    return this.sent.find(value => typeof value === 'object' && value !== null && (value as Record<string, unknown>)['id'] === id) as Record<string, unknown>
  }

  request(id: string, method: string, fields: Record<string, unknown> = {}): void {
    this.send({ id, method, ...fields })
  }

  spanFor(type: string, timeoutMs = 5_000): Promise<Record<string, unknown>> {
    const started = Date.now()
    return new Promise((resolve, reject) => {
      const timer = setInterval(() => {
        const found = this.sent.find(value => typeof value === 'object' && value !== null && (value as Record<string, unknown>)['type'] === type)
        if (found !== undefined) {
          clearInterval(timer)
          resolve(found as Record<string, unknown>)
          return
        }
        if (Date.now() - started > timeoutMs) {
          clearInterval(timer)
          reject(new Error(`timed out waiting for ${type}`))
        }
      }, 10)
    })
  }
}

class FakeMonitor implements InputMonitor {
  sealed = false
  constructor(
    private readonly sealResult: Partial<SealResult> = {},
    private readonly onSeal?: () => void,
    private readonly settle?: () => Promise<void>,
  ) {}
  arm(roots: readonly string[]) { return { ready: true, roots: [...roots], errors: [] } }
  async settleBaseline(): Promise<void> { await this.settle?.() }
  async seal(): Promise<SealResult> {
    this.onSeal?.()
    this.sealed = true
    return {
      sealedAt: new Date().toISOString(),
      complete: true,
      changed: false,
      changes: [],
      overflow: false,
      errors: [],
      barrierMs: [1],
      unattributed: [],
      rootMetadataChanges: [],
      ...this.sealResult,
    }
  }
  close(): void {}
}

interface FakeBehavior {
  exitCode?: number
  hang?: boolean
  ignoreStop?: boolean
  writeHex?: boolean
  hex?: string
  writeDeps?: boolean
  /** 静默构建：不输出实际链接命令，模拟 `make -s`。 */
  silentLinker?: boolean
  /** 根进程退出后 Job 里仍有活跃进程。 */
  activeProcesses?: number
  /** 进程退出前改写输入，模拟复核窗口内的输入变化。 */
  onExit?: () => void
}

const VALID_HEX = [
  ':020000040800F2',
  ':0400000000000000FC',
  ':00000001FF',
  '',
].join('\n')

const KEIL_TARGET = '调试 Target (UART)'
const UV4_LOG = 'Rebuild target: 调试 Target (UART)\r\n0 Error(s), 1 Warning(s).\r\n'

function fakeUv4Factory(options: {
  exitCode?: number
  activeProcesses?: number
  writeLog?: (path: string) => void
}): BuildProcessFactory {
  return {
    async prepare(request): Promise<PreparedBuild> {
      lastBuildRequest = request
      return {
        pid: 4242,
        jobHandle: 'job-uv4',
        resume() {},
        async wait() {
          const nativeOutput = join(request.cwd, 'Objects')
          mkdirSync(nativeOutput, { recursive: true })
          writeFileSync(join(nativeOutput, 'firmware.hex'), VALID_HEX)
          const logPath = request.args.at(-1)!
          if (options.writeLog === undefined) writeFileSync(logPath, UV4_LOG)
          else options.writeLog(logPath)
          return {
            activeProcesses: options.activeProcesses ?? 0,
            ...(options.exitCode === undefined ? {} : { exitCode: options.exitCode }),
          }
        },
        stop() {},
        close() {},
      }
    },
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>(res => { resolve = res })
  return { promise, resolve }
}

function fakeFactory(behavior: FakeBehavior = {}): BuildProcessFactory {
  return {
    async prepare(request: BuildRequest, onOutput: (stream: 'stdout' | 'stderr', text: string) => void): Promise<PreparedBuild> {
      lastBuildRequest = request
      let resolveStopped!: () => void
      const stopped = new Promise<void>(resolve => { resolveStopped = resolve })
      return {
        pid: 4242,
        jobHandle: 'job-1',
        resume() {
          if (behavior.writeHex === false && behavior.writeDeps === false) return
          const outputDir = request.env['BUILD_DIR']
          if (outputDir === undefined) throw new Error('BUILD_DIR was not provided')
          mkdirSync(outputDir, { recursive: true })
          if (behavior.writeHex !== false) writeFileSync(join(outputDir, 'firmware.hex'), behavior.hex ?? VALID_HEX)
          if (behavior.writeDeps !== false) {
            const projectRoot = dirname(request.cwd)
            writeFileSync(join(outputDir, 'main.d'), `main.o: ${join(projectRoot, 'Src', 'main.c')}\n`)
          }
          // 普通构建回显实际链接命令；静默构建没有这一行，不能用快照候选补位。
          const linkerScript = join(request.cwd, 'STM32F072.ld')
          if (behavior.silentLinker !== true && existsSync(linkerScript)) {
            onOutput('stdout', `arm-none-eabi-gcc -o Project.elf -T ${linkerScript} Src/main.c\n`)
          }
        },
        async wait() {
          if (behavior.hang !== true) {
            behavior.onExit?.()
            return { exitCode: behavior.exitCode ?? 0, activeProcesses: behavior.activeProcesses ?? 0 }
          }
          await stopped
          if (behavior.ignoreStop === true) return await new Promise<never>(() => {})
          return { exitCode: behavior.exitCode ?? 1, activeProcesses: 0 }
        },
        stop() { if (behavior.ignoreStop !== true) resolveStopped() },
        close() {},
      }
    },
  }
}

interface Harness {
  port: TestPort
  handle: OperationHostHandle
  projectRoot: string
  snapshot: BuildConfigSnapshot
  submit: (input?: { requestId?: string; revision?: number; sessionTier?: string }) => Record<string, unknown>
}

function harness(options: {
  backend?: 'cmake-gcc' | 'iar-ewarm'
  processFactory?: (outputDirectory: string) => BuildProcessFactory
  stopOnPhaseHandoff?: boolean
  uv4?: Parameters<typeof fakeUv4Factory>[0]
  behavior?: FakeBehavior
  seal?: Partial<SealResult>
  stopDeadlineMs?: number
  toolMismatch?: boolean
  enforcementUnavailable?: boolean
  snapshotJunction?: boolean
  linkerScript?: boolean
  /** 监测层报告无路径事件；默认不改变输入。 */
  rootMetadata?: boolean
  /** 在封存窗口内改写输入文件，模拟无法归属的窗口内变化。 */
  changeDuringSeal?: boolean
  /** 在封存窗口内改写文件再写回原字节：内容摘要不变，只有时间戳变。 */
  restoreDuringSeal?: boolean
  /** 在封存窗口内创建并删除一个临时文件：只有目录时间戳会变。 */
  transientFileDuringBuild?: boolean
  /** 在 seal 期间（检测层完成之后）创建并删除临时文件：结束快照在 seal 之后取。 */
  transientFileDuringSeal?: boolean
  /** 确认流程在 settleBaseline 的等待点挂起，用于构造在途旧确认。 */
  settleBaseline?: () => Promise<void>
  /** 派发前向主进程重新核对的会话/权限；默认不注入（视为不启用）。 */
  authorizationProvider?: (input: {
    operationId: string
    projectRoot: string
    sessionId: string
  }) => Promise<{ sessionId: string; sessionTier: 'read_only' | 'workspace_write' | 'danger_full_access' } | undefined>
  /** 待确认阶段的写入限制被释放时回调。 */
  onEnforcementDispose?: () => void
  writeScopes?: string[]
  outputScopeTemplate?: string
} = {}): Harness {
  const projectRoot = realpathSync.native(mkdtempSync(join(tmpdir(), 'mcu-build-scheduler-')))
  roots.push(projectRoot)
  mkdirSync(join(projectRoot, 'EIDE'), { recursive: true })
  mkdirSync(join(projectRoot, 'Src'), { recursive: true })
  writeFileSync(join(projectRoot, 'Src', 'main.c'), 'int main(void) { return 0; }\n')
  if (options.linkerScript !== false) writeFileSync(join(projectRoot, 'EIDE', 'STM32F072.ld'), 'MEMORY { FLASH : ORIGIN = 0x08000000 }\n')
  if (options.snapshotJunction === true) {
    const outside = mkdtempSync(join(tmpdir(), 'mcu-junction-target-'))
    roots.push(outside)
    writeFileSync(join(outside, 'external.h'), 'int external;\n')
    // 目录联接指到工程外：输入快照必须记缺口，成功判据必须拒绝。
    symlinkSync(outside, join(projectRoot, 'linked-input'), 'junction')
  }
  const toolPath = join(projectRoot, options.backend === 'cmake-gcc' ? 'cmake.exe'
    : options.backend === 'iar-ewarm' ? 'IarBuild.exe' : options.uv4 === undefined ? 'make.exe' : 'UV4.exe')
  const toolBytes = options.uv4 === undefined ? 'fake make' : 'fake UV4'
  writeFileSync(toolPath, toolBytes)
  const toolDigest = createHash('sha256').update(toolBytes).digest('hex')
  const outputScopeTemplate = options.outputScopeTemplate
    ?? join(projectRoot, '.mcu-desktop', 'mcu', 'builds', '{operationId}', 'output')
  const body: Omit<BuildConfigSnapshot, 'configDigest'> = {
    projectId: 'd04',
    projectRoot,
    buildConfigId: 'gcc-make',
    revision: 1,
    displayName: 'GCC / Make（EIDE）',
    entryType: 'makefile',
    entryPath: 'EIDE\\Makefile',
    workdir: 'EIDE',
    target: 'all',
    toolchain: 'gcc',
    projectConfigRevision: 1,
    executable: {
      path: toolPath,
      version: options.uv4 === undefined ? '3.81' : '5.43',
      size: toolBytes.length,
      sha256: options.toolMismatch === true ? 'a'.repeat(64) : toolDigest,
    },
    argv: ['-j1', 'all'],
    cwd: join(projectRoot, 'EIDE'),
    envWhitelist: [{ name: 'GCC_PATH', valueRef: 'binding:gcc' }],
    writeScopes: options.writeScopes ?? [projectRoot],
    outputScopeTemplate,
    externalRoots: [],
    macros: ['USE_HAL_DRIVER'],
    ...(options.uv4 === undefined ? {} : {
      buildConfigId: 'keil-mdk',
      displayName: 'Keil MDK',
      entryType: 'keil-project',
      entryPath: 'EIDE\\Firmware Demo.uvprojx',
      target: KEIL_TARGET,
      toolchain: 'keil-mdk',
      argv: ['-r', 'Firmware Demo.uvprojx', '-t', KEIL_TARGET, '-j0'],
      envWhitelist: [],
    }),
  }
  if (options.uv4 !== undefined) writeFileSync(join(body.cwd, 'Firmware Demo.uvprojx'), '<Project/>')
  const outputDirectory = join(projectRoot, 'native-output')
  if (options.backend !== undefined) {
    const cmake = options.backend === 'cmake-gcc'
    const entryPath = cmake ? 'CMakeLists.txt' : 'Firmware Demo.ewp'
    const target = cmake ? 'arm-debug' : 'Debug Board'
    const inputFiles = [entryPath, ...(cmake ? ['CMakePresets.json', 'included-presets.json'] : [])].map(name => {
      const path = join(projectRoot, name)
      const bytes = cmake ? '{}' : '<project/>'
      writeFileSync(path, bytes)
      return { path, sha256: createHash('sha256').update(bytes).digest('hex') }
    })
    Object.assign(body, {
      buildConfigId: options.backend, entryType: cmake ? 'cmake-project' : 'iar-project',
      toolchain: options.backend, entryPath, workdir: '.', cwd: projectRoot, target, inputFiles, outputDirectory,
      ...(cmake ? { configureArgv: ['--preset', 'configure-arm-debug'] } : {}),
      argv: cmake ? ['--build', '--preset', target] : [entryPath, '-make', target, '-log', 'all'],
    } satisfies Partial<BuildConfigSnapshot>)
  }
  const snapshot: BuildConfigSnapshot = { ...body, configDigest: configDigestOf(body) }
  let stoppedAtHandoff = false
  const port = new TestPort(operationId => port.send({ type: 'build-job-accepted', operationId }), operationId => {
    if (options.stopOnPhaseHandoff !== true || stoppedAtHandoff) return
    stoppedAtHandoff = true
    port.request('stop-between-phases', 'stopRunning', { operationId })
  })
  // 数据库放在工程外：真实布局下 userData 不在工程里，否则确认前的主机写入会改变输入摘要。
  const dataRoot = mkdtempSync(join(tmpdir(), 'mcu-build-host-'))
  roots.push(dataRoot)
  // 变化必须发生在结束快照之前；seal 期间的写入不属于复核窗口。
  const mutate: (() => void) | undefined = options.restoreDuringSeal === true
    ? () => {
        const path = join(projectRoot, 'Src', 'main.c')
        const original = readFileSync(path)
        writeFileSync(path, '/* temporary rewrite */\n')
        writeFileSync(path, original)
      }
    : options.changeDuringSeal === true
      ? () => { writeFileSync(join(projectRoot, 'Src', 'main.c'), '/* changed during build */\n') }
      : options.transientFileDuringBuild === true
        ? () => {
            const path = join(projectRoot, 'transient-input.tmp')
            writeFileSync(path, 'temporary\n')
            rmSync(path, { force: true })
          }
        : undefined
  const sandboxTemp = join(dataRoot, 'sandbox-temp')
  mkdirSync(sandboxTemp, { recursive: true })
  const handle = runOperationHost({
    port,
    databasePath: join(dataRoot, 'operations.sqlite'),
    buildProcessFactory: options.processFactory?.(outputDirectory) ?? (options.uv4 === undefined
      ? fakeFactory({ ...options.behavior, ...(mutate === undefined ? {} : { onExit: mutate }) })
      : fakeUv4Factory(options.uv4)),
    schedulerOptions: {
      monitorFactory: () => new FakeMonitor(
        {
          ...options.seal,
          ...(options.rootMetadata === true
            ? { rootMetadataChanges: [{ root: projectRoot, at: new Date().toISOString() }] }
            : {}),
        },
        options.transientFileDuringSeal === true
          ? () => {
              const path = join(projectRoot, 'transient-during-seal.tmp')
              writeFileSync(path, 'temporary\n')
              rmSync(path, { force: true })
            }
          : undefined,
        options.settleBaseline,
      ),
      enforcementFactory: () => {
        if (options.enforcementUnavailable === true) throw new Error('ACL sandbox unavailable')
        return {
          token: 1n,
          tempDir: sandboxTemp,
          level: 'acl' as const,
          reasons: [],
          dispose: () => { options.onEnforcementDispose?.() },
        }
      },
      ...(options.authorizationProvider === undefined ? {} : { authorizationProvider: options.authorizationProvider }),
      stopDeadlineMs: options.stopDeadlineMs ?? 200,
    },
  })
  hosts.push({ handle, port })
  port.request('register-1', 'registerBuildConfig', { snapshot, envValues: { GCC_PATH: join(projectRoot, 'toolchain') } })
  expect(port.reply('register-1')).toMatchObject({ ok: true, result: { confirmed: true } })
  let counter = 0
  return {
    port,
    handle,
    projectRoot,
    snapshot,
    submit: (input = {}) => {
      counter += 1
      const requestId = input.requestId ?? `req-${String(counter).padStart(8, '0')}`
      port.request(`submit-${counter}`, 'submitBuild', {
        input: {
          projectId: 'd04',
          sessionId: 's1',
          requestId,
          buildConfigId: snapshot.buildConfigId,
          buildConfigRevision: input.revision ?? 1,
          sessionTier: input.sessionTier ?? 'workspace_write',
        },
      })
      const reply = port.reply(`submit-${counter}`)
      return reply['result'] as Record<string, unknown>
    },
  }
}

async function readOperation(port: TestPort, operationId: string): Promise<Record<string, unknown>> {
  const id = `read-${operationId}-${Math.random()}`
  port.request(id, 'getOperation', { operationId })
  const reply = port.reply(id)
  expect(reply).toMatchObject({ ok: true })
  return reply['result'] as Record<string, unknown>
}

async function waitForLifecycle(port: TestPort, operationId: string, expected: string, timeoutMs = 5_000): Promise<Record<string, unknown>> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const read = await readOperation(port, operationId)
    const operation = read['operation'] as Record<string, unknown>
    if (String(operation['lifecycle']) === expected) return read
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for lifecycle ${expected}`)
}

async function waitForResult(port: TestPort, operationId: string, timeoutMs = 5_000): Promise<Record<string, unknown>> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const read = await readOperation(port, operationId)
    const operation = read['operation'] as Record<string, unknown>
    if (['ended', 'cancelled', 'stopped', 'result_unknown'].includes(String(operation['lifecycle']))) return read
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('timed out waiting for a terminal lifecycle')
}

/** 确认是异步回复：轮询等待对应 id 的回执。 */
async function replyFor(port: TestPort, id: string, timeoutMs = 5_000): Promise<Record<string, unknown>> {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const found = port.sent.find(value => typeof value === 'object' && value !== null && (value as Record<string, unknown>)['id'] === id)
    if (found !== undefined) return found as Record<string, unknown>
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error(`timed out waiting for reply ${id}`)
}

/**
 * 提交并完成用户确认。返回确认回执；确认被拒绝时原样返回错误帧，供反例断言。
 */
async function submitAndConfirm(
  run: Harness,
  input: { requestId?: string; planDigest?: string } = {},
): Promise<{ operationId: string; pending: Record<string, unknown> | undefined; confirm: Record<string, unknown> }> {
  const receipt = run.submit(input)
  const operationId = String(receipt['operationId'])
  if (receipt['lifecycle'] === 'ended') return { operationId, pending: undefined, confirm: {} }
  const awaiting = await waitForLifecycle(run.port, operationId, 'awaiting_confirmation')
  const pending = awaiting['pending'] as Record<string, unknown> | undefined
  run.port.request(`confirm-${operationId}`, 'confirmOperation', {
    operationId,
    planDigest: input.planDigest ?? pending?.['planDigest'],
    decidedBy: 'user:test',
    sessionId: 's1',
    sessionTier: 'workspace_write',
  })
  return { operationId, pending, confirm: await replyFor(run.port, `confirm-${operationId}`) }
}

describe('dispatch gate needs an explicit confirmation', () => {
  it('stops at awaiting_confirmation with the actual plan, and only then dispatches', async () => {
    const run = harness()
    const receipt = run.submit({})
    expect(receipt).toMatchObject({ lifecycle: 'waiting' })
    const awaiting = await waitForLifecycle(run.port, String(receipt['operationId']), 'awaiting_confirmation')
    const pending = awaiting['pending'] as Record<string, unknown>
    const plan = pending['plan'] as Record<string, unknown>
    expect(plan).toMatchObject({ executable: { path: run.snapshot.executable.path }, cwd: run.snapshot.cwd })
    // 执行计划里的命令必须与实际执行一致：BUILD_DIR 以 make 命令行变量给出。
    expect(plan['argv']).toEqual(['-j1', 'all', expect.stringContaining('BUILD_DIR=')])
    expect((plan['argv'] as string[])[2]).toContain('builds')
    expect((plan['resources'] as Record<string, unknown>)['writeScopes']).toEqual([run.projectRoot])
    expect((awaiting['operation'] as Record<string, unknown>)['awaitingReason']).toBe('confirmation_required:standard')
    // 未确认前不派发、不占资源。
    expect(awaiting['attempt']).toBeUndefined()
    expect(awaiting['occupancy']).toBeUndefined()

    run.port.request('confirm-1', 'confirmOperation', {
      operationId: String(receipt['operationId']),
      planDigest: pending['planDigest'],
      decidedBy: 'user:test',
      sessionId: 's1',
      sessionTier: 'workspace_write',
    })
    expect(await replyFor(run.port, 'confirm-1')).toMatchObject({ ok: true, result: { lifecycle: 'running' } })
    const read = await waitForResult(run.port, String(receipt['operationId']))
    expect((read['result'] as Record<string, unknown>)['outcome']).toBe('succeeded')
  })

  it('rejects a confirmation for a different plan digest', async () => {
    const run = harness()
    const { confirm } = await submitAndConfirm(run, { planDigest: 'b'.repeat(64) })
    expect(confirm).toMatchObject({ ok: false, code: 'STALE_CONTEXT' })
    const operationId = String(run.submit({ requestId: 'req-another1' })['operationId'])
    expect((await readOperation(run.port, operationId))['operation']).toBeDefined()
  })

  it('refuses to dispatch when inputs changed between review and confirmation', async () => {
    const run = harness()
    const receipt = run.submit({})
    const operationId = String(receipt['operationId'])
    const awaiting = await waitForLifecycle(run.port, operationId, 'awaiting_confirmation')
    const firstDigest = (awaiting['pending'] as Record<string, unknown>)['planDigest']
    // 用户在确认前改了源码。
    writeFileSync(join(run.projectRoot, 'Src', 'main.c'), 'int main(void) { return 1; }\n')
    run.port.request('confirm-1', 'confirmOperation', {
      operationId, planDigest: firstDigest, decidedBy: 'user:test', sessionId: 's1', sessionTier: 'workspace_write',
    })
    expect(await replyFor(run.port, 'confirm-1')).toMatchObject({ ok: false, code: 'STALE_CONTEXT' })
    const refreshed = await readOperation(run.port, operationId)
    expect((refreshed['operation'] as Record<string, unknown>)['lifecycle']).toBe('awaiting_confirmation')
    const newDigest = (refreshed['pending'] as Record<string, unknown>)['planDigest']
    expect(newDigest).not.toBe(firstDigest)
    expect(refreshed['attempt']).toBeUndefined()
  })

  it('marks the previous pending submission as replaced', async () => {
    const run = harness()
    const first = run.submit({ requestId: 'req-first001' })
    const firstId = String(first['operationId'])
    await waitForLifecycle(run.port, firstId, 'awaiting_confirmation')
    const second = run.submit({ requestId: 'req-second01' })
    const secondId = String(second['operationId'])
    const replaced = await readOperation(run.port, firstId)
    expect((replaced['operation'] as Record<string, unknown>)['lifecycle']).toBe('cancelled')
    expect((replaced['operation'] as Record<string, unknown>)['replacedBy']).toBe(secondId)
    expect((replaced['result'] as Record<string, unknown>)['termination']).toBe('cancelled')
    expect(replaced['pending']).toBeUndefined()
    const prepared = await waitForLifecycle(run.port, secondId, 'awaiting_confirmation')
    expect((prepared['operation'] as Record<string, unknown>)['lifecycle']).toBe('awaiting_confirmation')
  })

  it('does not accept a second confirmation after dispatch', async () => {
    const run = harness({ behavior: { hang: true } })
    const { operationId, pending, confirm } = await submitAndConfirm(run)
    expect(confirm).toMatchObject({ ok: true })
    await run.port.spanFor('build-job-prepared')
    run.port.request('confirm-2', 'confirmOperation', {
      operationId, planDigest: pending?.['planDigest'], decidedBy: 'user:test',
      sessionId: 's1', sessionTier: 'workspace_write',
    })
    expect(await replyFor(run.port, 'confirm-2')).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT' })
  })
})

describe('build execution evidence', () => {
  it('projects the recorded toolchain after a newer build config revision supersedes it', async () => {
    const run = harness()
    const { operationId } = await submitAndConfirm(run)
    await waitForResult(run.port, operationId)
    const { configDigest: _, ...previous } = run.snapshot
    const next = {
      ...previous,
      revision: 2,
      entryType: 'keil-project',
      toolchain: 'keil-mdk',
      entryPath: 'EIDE\\Firmware Demo.uvprojx',
      target: KEIL_TARGET,
      argv: ['-r', 'Firmware Demo.uvprojx', '-t', KEIL_TARGET, '-j0'],
    }
    run.port.request('register-keil-revision', 'registerBuildConfig', { snapshot: next })
    expect(run.port.reply('register-keil-revision')).toMatchObject({ ok: true })
    expect((await readOperation(run.port, operationId))['buildToolchain']).toBe('gcc')
  })

  it('runs a clean build, archives the evidence and exposes the artifact only on success', async () => {
    const run = harness()
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect((read['operation'] as Record<string, unknown>)['lifecycle']).toBe('ended')
    const result = read['result'] as Record<string, unknown>
    expect(result['outcome']).toBe('succeeded')
    expect(result['artifacts']).toHaveLength(1)
    expect((result['artifacts'] as Array<Record<string, unknown>>)[0]).toMatchObject({ role: 'hex', size: expect.any(Number) })
    expect(result['failureCode']).toBeNull()
    expect((read['occupancy'] as Record<string, unknown>)['state']).toBe('released')
    const archiveDir = join(run.projectRoot, '.mcu-desktop', 'mcu', 'builds', operationId)
    expect(existsSync(join(archiveDir, 'inputs.json'))).toBe(true)
    expect(existsSync(join(archiveDir, 'result.json'))).toBe(true)
    expect(existsSync(join(archiveDir, 'output', 'firmware.hex'))).toBe(true)
    expect(existsSync(join(archiveDir, 'build.log'))).toBe(true)
    // 进程以受限令牌启动，TEMP/TMP 指向沙箱授予的临时目录。
    expect(lastBuildRequest?.restrictedToken).toBe(1n)
    expect(lastBuildRequest?.env['TEMP']).toContain('sandbox-temp')
    expect(lastBuildRequest?.env['TMP']).toContain('sandbox-temp')
  })

  it('blocks before confirmation when filesystem write enforcement is unavailable', async () => {
    const run = harness({ enforcementUnavailable: true })
    const receipt = run.submit({})
    const read = await waitForResult(run.port, String(receipt['operationId']))
    expect((read['operation'] as Record<string, unknown>)['lifecycle']).toBe('ended')
    expect(read['result']).toMatchObject({ outcome: 'blocked', failureCode: 'permission_problem' })
    expect(read['pending']).toBeUndefined()
    expect(lastBuildRequest).toBeUndefined()
  })

  it('downgrades to unverified when the input snapshot has gaps', async () => {
    const run = harness({ snapshotJunction: true })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect((read['result'] as Record<string, unknown>)['outcome']).toBe('unverified')
    const facts = (read['attempt'] as Record<string, unknown>)['facts'] as Record<string, unknown>
    expect(facts['evidenceGaps']).toEqual(expect.arrayContaining([expect.stringContaining('symlink:linked-input')]))
    expect(facts['snapshotOk']).toBe(false)
  })

  it('downgrades to unverified when the linker script cannot be resolved', async () => {
    const run = harness({ linkerScript: false })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect((read['result'] as Record<string, unknown>)['outcome']).toBe('unverified')
    const facts = (read['attempt'] as Record<string, unknown>)['facts'] as Record<string, unknown>
    expect(facts['evidenceGaps']).toContain('linker-script-unresolved')
  })

  it('downgrades to unverified when the log has no actual linker command', async () => {
    // 静默构建（make -s）没有 -T 回显；工程内未使用的 .ld 不能被当成链接输入。
    const run = harness({ behavior: { silentLinker: true } })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect(read['result']).toMatchObject({ outcome: 'unverified', failureCode: 'artifact_missing', artifacts: [] })
    const facts = (read['attempt'] as Record<string, unknown>)['facts'] as Record<string, unknown>
    expect(facts['evidenceGaps']).toContain('linker-command-missing')
    expect(facts['linkerInput']).toBeNull()
    expect(facts['linkerDiscovered']).toBeTruthy()
  })

  it('accepts unattributed root-metadata events when the roots and inputs are unchanged', async () => {
    const run = harness({ rootMetadata: true })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect((read['result'] as Record<string, unknown>)['outcome']).toBe('succeeded')
    const facts = (read['attempt'] as Record<string, unknown>)['facts'] as Record<string, Record<string, unknown>>
    expect((facts['seal'] as Record<string, unknown>)['rootMetadataChanges']).toHaveLength(1)
  })

  it('rejects unattributed events when inputs changed before the seal', async () => {
    const run = harness({ rootMetadata: true, changeDuringSeal: true })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect((read['result'] as Record<string, unknown>)['outcome']).toBe('unverified')
    // G-18：输入/监测证据不完整统一为 artifact_missing，不标成宿主内部错误。
    expect((read['result'] as Record<string, unknown>)['failureCode']).toBe('artifact_missing')
  })

  it('rejects unattributed events when a file was rewritten and restored to the same bytes', async () => {
    const run = harness({ rootMetadata: true, restoreDuringSeal: true })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    // 内容摘要起止一致，但文件确实被写过：不能靠摘要放行。
    expect((read['result'] as Record<string, unknown>)['outcome']).toBe('unverified')
    const facts = (read['attempt'] as Record<string, unknown>)['facts'] as Record<string, unknown>
    expect(facts['evidenceGaps']).toEqual(expect.arrayContaining([expect.stringContaining('input-restored')]))
    expect(facts['snapshotOk']).toBe(true)
  })

  it('rejects unattributed events when a file appeared and disappeared during the build', async () => {
    const run = harness({ rootMetadata: true, transientFileDuringBuild: true })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    // 摘要和现存文件时间戳都不变；只有目录时间戳能证明曾有文件出现又消失。
    expect((read['result'] as Record<string, unknown>)['outcome']).toBe('unverified')
    const facts = (read['attempt'] as Record<string, unknown>)['facts'] as Record<string, unknown>
    expect(facts['evidenceGaps']).toEqual(expect.arrayContaining([expect.stringContaining('directory-changed')]))
    expect(facts['snapshotOk']).toBe(true)
  })

  it('rejects a transient file when it appears after the seal starts', async () => {
    const run = harness({ rootMetadata: true, transientFileDuringSeal: true })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    // 结束快照在 seal 之后取：屏障完成前的短暂文件也必须被目录元数据发现。
    expect((read['result'] as Record<string, unknown>)['outcome']).toBe('unverified')
    const facts = (read['attempt'] as Record<string, unknown>)['facts'] as Record<string, unknown>
    expect(facts['evidenceGaps']).toEqual(expect.arrayContaining([expect.stringContaining('directory-changed')]))
  })
  it('downgrades to unverified when the monitor observed changes', async () => {
    const run = harness({ seal: { changed: true, complete: true } })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    const result = read['result'] as Record<string, unknown>
    expect(result['outcome']).toBe('unverified')
    expect(result['artifacts']).toEqual([])
    expect(result['failureCode']).toBe('artifact_missing')
  })

  it('downgrades to unverified when no hex artifact was produced', async () => {
    const run = harness({ behavior: { writeHex: false } })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect(read['result']).toMatchObject({ outcome: 'unverified', failureCode: 'artifact_missing', artifacts: [] })
  })

  it('downgrades to unverified when the hex is malformed', async () => {
    const run = harness({ behavior: { hex: 'not a hex file\n' } })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect((read['result'] as Record<string, unknown>)['outcome']).toBe('unverified')
  })

  it('downgrades to unverified when the archive cannot be written', async () => {
    // 页面层无法注入归档写入失败；这里直接让归档写抛错，验证成功构建也必须降级。
    const spy = vi.spyOn(BuildArchive.prototype, 'writeJson').mockImplementation(() => {
      throw new Error('disk full')
    })
    try {
      const run = harness()
      const { operationId } = await submitAndConfirm(run)
      const read = await waitForResult(run.port, operationId)
      expect(read['result']).toMatchObject({ outcome: 'unverified', failureCode: 'internal', artifacts: [] })
      const facts = (read['attempt'] as Record<string, unknown>)['facts'] as Record<string, unknown>
      expect(facts['archiveVerified']).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it('records a non-zero make exit as a project failure', async () => {
    const run = harness({ behavior: { exitCode: 2 } })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect(read['result']).toMatchObject({ outcome: 'failed', failureCode: 'project_config_error' })
    expect((read['result'] as Record<string, unknown>)['processExit']).toEqual({ exitCode: 2 })
  })

  it('blocks a build whose tool identity changed after registration', async () => {
    const run = harness({ toolMismatch: true })
    const receipt = run.submit({})
    const read = await waitForResult(run.port, String(receipt['operationId']))
    expect((read['operation'] as Record<string, unknown>)['lifecycle']).toBe('ended')
    expect(read['result']).toMatchObject({ outcome: 'blocked', failureCode: 'environment_changed' })
    expect(read['attempt']).toBeUndefined()
  })

  it('blocks an unknown or superseded build config revision', async () => {
    const run = harness()
    const receipt = run.submit({ revision: 9 })
    expect(receipt).toMatchObject({ lifecycle: 'ended', outcome: 'blocked', failureCode: 'project_config_error' })
  })

  it('requires strong confirmation when the write scope escapes the project, without dispatching', async () => {
    const run = harness({ writeScopes: ['C:\\outside-scope'] })
    const receipt = run.submit({})
    const read = await waitForLifecycle(run.port, String(receipt['operationId']), 'awaiting_confirmation')
    const operation = read['operation'] as Record<string, unknown>
    expect(String(operation['awaitingReason'])).toContain('confirmation_required:strong')
    expect(read['attempt']).toBeUndefined()
    // 本切片没有强确认入口：一次点击不能降级使用。
    const pending = read['pending'] as Record<string, unknown>
    run.port.request('confirm-strong', 'confirmOperation', {
      operationId: String(receipt['operationId']), planDigest: pending['planDigest'], decidedBy: 'user:test',
      sessionId: 's1', sessionTier: 'workspace_write',
    })
    expect(await replyFor(run.port, 'confirm-strong')).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT' })
  })

  it('rejects a read-only session before any process is created', async () => {
    const run = harness()
    const receipt = run.submit({ sessionTier: 'read_only' })
    const read = await waitForResult(run.port, String(receipt['operationId']))
    expect(read['result']).toMatchObject({ outcome: 'blocked', failureCode: 'permission_problem' })
  })

  it('keeps the result unknown and the project occupied when the Job still has processes', async () => {
    const run = harness({ behavior: { activeProcesses: 1 } })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect((read['operation'] as Record<string, unknown>)['lifecycle']).toBe('result_unknown')
    expect((read['occupancy'] as Record<string, unknown>)['state']).toBe('release_pending')
    expect(read['result']).toBeUndefined()
    const facts = (read['attempt'] as Record<string, unknown>)['facts'] as Record<string, unknown>
    expect(facts['activeProcesses']).toBe(1)
    // 未收敛时不能向主进程交还 Job 句柄。
    const released = run.port.sent.filter(message =>
      typeof message === 'object' && message !== null
      && (message as Record<string, unknown>)['type'] === 'build-job-released'
      && (message as Record<string, unknown>)['operationId'] === operationId)
    expect(released).toHaveLength(0)
    // 同工程后续构建保持等待，不抢占已占用工程。
    const second = run.submit({ requestId: 'req-blocked01' })
    expect(second).toMatchObject({ lifecycle: 'waiting' })
  })

  it('rejects a confirmation from another session', async () => {
    const run = harness()
    const receipt = run.submit({})
    const operationId = String(receipt['operationId'])
    const awaiting = await waitForLifecycle(run.port, operationId, 'awaiting_confirmation')
    const pending = awaiting['pending'] as Record<string, unknown>
    run.port.request('confirm-other-session', 'confirmOperation', {
      operationId, planDigest: pending['planDigest'], decidedBy: 'user:test',
      sessionId: 'session-other', sessionTier: 'workspace_write',
    })
    expect(await replyFor(run.port, 'confirm-other-session')).toMatchObject({ ok: false, code: 'STALE_CONTEXT' })
    const read = await readOperation(run.port, operationId)
    expect((read['operation'] as Record<string, unknown>)['lifecycle']).toBe('awaiting_confirmation')
    expect(read['attempt']).toBeUndefined()
    expect(read['pending']).toBeUndefined()
  })

  it('re-checks the current permission tier at confirmation time', async () => {
    const run = harness()
    const receipt = run.submit({})
    const operationId = String(receipt['operationId'])
    const awaiting = await waitForLifecycle(run.port, operationId, 'awaiting_confirmation')
    const pending = awaiting['pending'] as Record<string, unknown>
    // 等待确认期间权限被收紧到只读：确认不能沿用提交时的权限档。
    run.port.request('confirm-readonly', 'confirmOperation', {
      operationId, planDigest: pending['planDigest'], decidedBy: 'user:test',
      sessionId: 's1', sessionTier: 'read_only',
    })
    expect(await replyFor(run.port, 'confirm-readonly')).toMatchObject({ ok: true })
    const read = await waitForResult(run.port, operationId)
    expect((read['operation'] as Record<string, unknown>)['lifecycle']).toBe('ended')
    expect(read['result']).toMatchObject({ outcome: 'blocked', failureCode: 'permission_problem' })
    expect(lastBuildRequest).toBeUndefined()
  })

  it('invalidates a confirmation when the tier changes without changing the strength', async () => {
    const run = harness()
    const receipt = run.submit({})
    const operationId = String(receipt['operationId'])
    const awaiting = await waitForLifecycle(run.port, operationId, 'awaiting_confirmation')
    const pending = awaiting['pending'] as Record<string, unknown>
    // 两档的最终强度都是 standard；档位本身变了就必须重新确认。
    run.port.request('confirm-tier', 'confirmOperation', {
      operationId, planDigest: pending['planDigest'], decidedBy: 'user:test',
      sessionId: 's1', sessionTier: 'danger_full_access',
    })
    expect(await replyFor(run.port, 'confirm-tier')).toMatchObject({ ok: false, code: 'STALE_CONTEXT' })
    const refreshed = await readOperation(run.port, operationId)
    expect((refreshed['operation'] as Record<string, unknown>)['lifecycle']).toBe('awaiting_confirmation')
    expect(refreshed['attempt']).toBeUndefined()
    const next = refreshed['pending'] as Record<string, unknown>
    expect((next['facts'] as Record<string, unknown>)['sessionTier']).toBe('danger_full_access')
    run.port.request('confirm-tier-2', 'confirmOperation', {
      operationId, planDigest: next['planDigest'], decidedBy: 'user:test',
      sessionId: 's1', sessionTier: 'danger_full_access',
    })
    expect(await replyFor(run.port, 'confirm-tier-2')).toMatchObject({ ok: true })
    const done = await waitForResult(run.port, operationId)
    expect((done['result'] as Record<string, unknown>)['outcome']).toBe('succeeded')
  })

  it('blocks dispatch when the session turns read-only while confirming', async () => {
    const gate = deferred()
    const entered = deferred()
    let blocked = false
    let tier: 'workspace_write' | 'read_only' = 'workspace_write'
    const run = harness({
      settleBaseline: () => {
        if (blocked) return Promise.resolve()
        blocked = true
        entered.resolve()
        return gate.promise
      },
      authorizationProvider: async () => ({ sessionId: 's1', sessionTier: tier }),
    })
    const receipt = run.submit({})
    const operationId = String(receipt['operationId'])
    const awaiting = await waitForLifecycle(run.port, operationId, 'awaiting_confirmation')
    const pending = awaiting['pending'] as Record<string, unknown>
    run.port.request('confirm-a', 'confirmOperation', {
      operationId, planDigest: pending['planDigest'], decidedBy: 'user:test',
      sessionId: 's1', sessionTier: 'workspace_write',
    })
    await entered.promise
    tier = 'read_only'
    gate.resolve()
    expect(await replyFor(run.port, 'confirm-a')).toMatchObject({
      ok: true,
      result: { lifecycle: 'ended', outcome: 'blocked', failureCode: 'permission_problem' },
    })
    const read = await readOperation(run.port, operationId)
    expect(read['attempt']).toBeUndefined()
    expect(lastBuildRequest).toBeUndefined()
  })

  it('returns a conflict for a second confirmation instead of touching the operation', async () => {
    const gate = deferred()
    const entered = deferred()
    let blocked = false
    const run = harness({
      settleBaseline: () => {
        if (blocked) return Promise.resolve()
        blocked = true
        entered.resolve()
        return gate.promise
      },
    })
    const receipt = run.submit({})
    const operationId = String(receipt['operationId'])
    const awaiting = await waitForLifecycle(run.port, operationId, 'awaiting_confirmation')
    const pending = awaiting['pending'] as Record<string, unknown>
    run.port.request('confirm-a', 'confirmOperation', {
      operationId, planDigest: pending['planDigest'], decidedBy: 'user:test',
      sessionId: 's1', sessionTier: 'workspace_write',
    })
    await entered.promise
    run.port.request('confirm-b', 'confirmOperation', {
      operationId, planDigest: pending['planDigest'], decidedBy: 'user:test',
      sessionId: 's1', sessionTier: 'workspace_write',
    })
    // 第二个确认不得碰归档/待确认状态，只报“正在确认”。
    expect(await replyFor(run.port, 'confirm-b')).toMatchObject({ ok: false, code: 'REQUEST_CONFLICT' })
    const during = await readOperation(run.port, operationId)
    expect((during['operation'] as Record<string, unknown>)['lifecycle']).toBe('awaiting_confirmation')
    expect(during['pending']).toBeDefined()
    gate.resolve()
    expect(await replyFor(run.port, 'confirm-a')).toMatchObject({ ok: true })
    const done = await waitForResult(run.port, operationId)
    expect((done['result'] as Record<string, unknown>)['outcome']).toBe('succeeded')
  })

  it('blocks dispatch when the config revision is superseded while confirmation is waiting', async () => {
    const gate = deferred()
    const entered = deferred()
    let blocked = false
    const run = harness({
      settleBaseline: () => {
        if (blocked) return Promise.resolve()
        blocked = true
        entered.resolve()
        return gate.promise
      },
    })
    const receipt = run.submit({})
    const operationId = String(receipt['operationId'])
    const awaiting = await waitForLifecycle(run.port, operationId, 'awaiting_confirmation')
    const pending = awaiting['pending'] as Record<string, unknown>
    run.port.request('confirm-a', 'confirmOperation', {
      operationId, planDigest: pending['planDigest'], decidedBy: 'user:test',
      sessionId: 's1', sessionTier: 'workspace_write',
    })
    await entered.promise
    const { configDigest: _ignored, ...body } = run.snapshot
    const nextBody = { ...body, revision: 2, argv: ['-j2', 'all'] }
    run.port.request('register-2', 'registerBuildConfig', {
      snapshot: { ...nextBody, configDigest: configDigestOf(nextBody) },
      envValues: { GCC_PATH: join(run.projectRoot, 'toolchain') },
    })
    expect(run.port.reply('register-2')).toMatchObject({ ok: true, result: { confirmed: true } })
    gate.resolve()
    // 等待期间修订 1 已被取代：不能再用旧计划派发。
    expect(await replyFor(run.port, 'confirm-a')).toMatchObject({
      ok: true,
      result: { lifecycle: 'ended', outcome: 'blocked', failureCode: 'project_config_error' },
    })
    const read = await readOperation(run.port, operationId)
    expect(read['attempt']).toBeUndefined()
    expect(lastBuildRequest).toBeUndefined()
  })

  it('returns a conflict for a cross-session confirmation while another confirmation is in flight', async () => {
    const gate = deferred()
    const entered = deferred()
    let blocked = false
    const run = harness({
      settleBaseline: () => {
        if (blocked) return Promise.resolve()
        blocked = true
        entered.resolve()
        return gate.promise
      },
    })
    const receipt = run.submit({})
    const operationId = String(receipt['operationId'])
    const awaiting = await waitForLifecycle(run.port, operationId, 'awaiting_confirmation')
    const pending = awaiting['pending'] as Record<string, unknown>
    run.port.request('confirm-a', 'confirmOperation', {
      operationId, planDigest: pending['planDigest'], decidedBy: 'user:test',
      sessionId: 's1', sessionTier: 'workspace_write',
    })
    await entered.promise
    // 另一个会话的确认请求与在途确认冲突，不删除待确认计划、也不改动操作状态。
    run.port.request('confirm-other', 'confirmOperation', {
      operationId, planDigest: pending['planDigest'], decidedBy: 'user:test',
      sessionId: 'session-other', sessionTier: 'workspace_write',
    })
    expect(await replyFor(run.port, 'confirm-other')).toMatchObject({ ok: false, code: 'REQUEST_CONFLICT' })
    expect((await readOperation(run.port, operationId))['pending']).toBeDefined()
    gate.resolve()
    expect(await replyFor(run.port, 'confirm-a')).toMatchObject({ ok: true })
    const read = await waitForResult(run.port, operationId)
    expect((read['result'] as Record<string, unknown>)['outcome']).toBe('succeeded')
  })
  it('dedups a retried request and keeps a single operation', async () => {
    const run = harness({ behavior: { exitCode: 2 } })
    const first = run.submit({ requestId: 'req-abcdefgh' })
    const awaiting = await waitForLifecycle(run.port, String(first['operationId']), 'awaiting_confirmation')
    const pending = awaiting['pending'] as Record<string, unknown>
    run.port.request('confirm-dedup', 'confirmOperation', {
      operationId: String(first['operationId']), planDigest: pending['planDigest'], decidedBy: 'user:test',
      sessionId: 's1', sessionTier: 'workspace_write',
    })
    await waitForResult(run.port, String(first['operationId']))
    const second = run.submit({ requestId: 'req-abcdefgh' })
    expect(second['operationId']).toBe(first['operationId'])
    const finished = run.port.sent.filter(message =>
      typeof message === 'object' && message !== null && (message as Record<string, unknown>)['type'] === 'build-finished')
    expect(finished).toHaveLength(1)
  })
})

describe('managed CMake and IAR phases', () => {
  function nativeFactory(behavior: {
    configureExit?: number
    buildExit?: number
    writeHex?: boolean
    keepDepfiles?: boolean
    holdConfigure?: boolean
    onConfigureExit?: () => void
    iarBuildLog?: string
  } = {}) {
    const calls: BuildRequest[] = []
    const resumed: string[] = []
    const stopped = deferred()
    const factory = (outputDirectory: string): BuildProcessFactory => ({
      async prepare(request, onOutput) {
        calls.push(request)
        const configure = request.args[0] === '--preset'
        const cmake = configure || request.args[0] === '--build'
        const exitCode = configure ? behavior.configureExit ?? 0 : behavior.buildExit ?? 0
        return {
          pid: 4242 + calls.length,
          jobHandle: String(calls.length),
          resume() {
            resumed.push(configure ? 'configure' : 'build')
            if (configure) {
              if (exitCode !== 0) onOutput('stderr', 'CMake Error at CMakeLists.txt:12 (message):\n  The selected board is unsupported.\n')
              else onOutput('stdout', 'Configuring done\n')
              return
            }
            mkdirSync(outputDirectory, { recursive: true })
            if (behavior.writeHex !== false) writeFileSync(join(outputDirectory, 'firmware.hex'), VALID_HEX)
            if (cmake && behavior.keepDepfiles !== false) {
              writeFileSync(join(outputDirectory, 'main.d'), 'main.o: ../Src/main.c\n')
            }
            if (exitCode !== 0) onOutput('stderr', cmake ? 'main.c:3: error: missing definition\n'
              : behavior.iarBuildLog ?? 'Error[Pe020]: identifier is undefined\n')
            else if (cmake) onOutput('stdout', '[2/3] arm-none-eabi-gcc -T ../EIDE/STM32F072.ld -o firmware.elf\n')
          },
          async wait() {
            if (configure && behavior.holdConfigure === true) {
              await stopped.promise
              return { exitCode: 1, activeProcesses: 0 }
            }
            if (configure) behavior.onConfigureExit?.()
            return { exitCode, activeProcesses: 0 }
          },
          stop() { stopped.resolve() },
          close() {},
        }
      },
    })
    return { factory, calls, resumed }
  }

  it('binds and hands off both CMake Jobs and verifies fresh binary-directory evidence', async () => {
    const native = nativeFactory()
    const run = harness({ backend: 'cmake-gcc', processFactory: native.factory })
    const { operationId, pending, confirm } = await submitAndConfirm(run)
    expect(confirm).toMatchObject({ ok: true })
    expect(pending).toMatchObject({
      plan: {
        argv: ['--build', '--preset', 'arm-debug'],
        resources: { outputScope: run.snapshot.outputDirectory },
        steps: [{ stepId: 'b0', inputDigest: expect.any(String) }, { stepId: 'b1' }, { stepId: 'b2' }],
      },
      facts: { configureArgv: ['--preset', 'configure-arm-debug'], outputDirectory: run.snapshot.outputDirectory },
    })
    const result = await waitForResult(run.port, operationId)
    expect(native.calls.map(call => call.args)).toEqual([run.snapshot.configureArgv, run.snapshot.argv])
    expect(native.calls.every(call => call.restrictedToken === 1n && call.env['BUILD_DIR'] === undefined)).toBe(true)
    expect(run.port.sent.filter(frame => String((frame as { type?: string }).type).startsWith('build-job-')).map(frame =>
      (frame as { type: string }).type)).toEqual([
      'build-job-prepared', 'build-job-released', 'build-job-prepared', 'build-job-released',
    ])
    const facts = (result['attempt'] as { facts?: unknown }).facts
    expect(result, JSON.stringify(facts)).toMatchObject({
      buildToolchain: 'cmake-gcc',
      result: { outcome: 'succeeded', artifacts: [{ role: 'hex' }], steps: [
        { stepId: 'b0', status: 'succeeded' }, { stepId: 'b1', status: 'succeeded' }, { stepId: 'b2', status: 'succeeded' },
      ] },
      attempt: { facts: { coverage: { gap: null, dependencies: 1 }, linkerInput: join(run.projectRoot, 'EIDE', 'STM32F072.ld') } },
    })
    const archiveDir = BuildArchive.pathFor(run.projectRoot, operationId)
    expect(readFileSync(join(archiveDir, 'configure.log'), 'utf8')).toContain('Configuring done')
    expect(readFileSync(join(archiveDir, 'build-phase.log'), 'utf8')).toContain('firmware.elf')
    expect(readFileSync(join(archiveDir, 'output', 'firmware.hex'), 'utf8')).toBe(VALID_HEX)
  })

  it.each([
    { configureExit: 1, buildExit: 0, outcome: 'failed', phase: 'configure', message: 'The selected board is unsupported.' },
    { configureExit: 0, buildExit: 1, outcome: 'partial_success', phase: 'build', message: 'missing definition' },
  ])('records $phase failure and excludes existing HEX', async ({ configureExit, buildExit, outcome, phase, message }) => {
    const native = nativeFactory({ configureExit, buildExit })
    const run = harness({ backend: 'cmake-gcc', processFactory: native.factory })
    const { operationId } = await submitAndConfirm(run)
    expect(await waitForResult(run.port, operationId)).toMatchObject({
      result: { outcome, artifacts: [], steps: [
        { stepId: 'b0', status: configureExit === 0 ? 'succeeded' : 'failed' },
        { stepId: 'b1', status: configureExit === 0 ? 'failed' : 'not_started' },
        { stepId: 'b2', status: 'not_started' },
      ] },
      attempt: { facts: { diagnostics: {
        phase, first: { severity: 'error', message: expect.stringContaining(message) },
        logEvidenceId: (phase === 'configure' ? 'ev-configure-log-' : 'ev-log-') + operationId,
      } } },
    })
    expect(native.resumed).toEqual(configureExit === 0 ? ['configure', 'build'] : ['configure'])
  })

  it('stops at the Job handoff without preparing the CMake build Job', async () => {
    const native = nativeFactory()
    const run = harness({ backend: 'cmake-gcc', processFactory: native.factory, stopOnPhaseHandoff: true })
    const { operationId } = await submitAndConfirm(run)
    expect(await waitForResult(run.port, operationId)).toMatchObject({
      operation: { lifecycle: 'stopped' },
      result: { outcome: 'partial_success', artifacts: [], steps: [{ status: 'succeeded' }, { status: 'not_started' }, { status: 'not_started' }] },
    })
    expect(native.calls).toHaveLength(1)
  })

  it('terminates a running configure Job without starting the build', async () => {
    const native = nativeFactory({ holdConfigure: true })
    const run = harness({ backend: 'cmake-gcc', processFactory: native.factory })
    const { operationId } = await submitAndConfirm(run)
    await vi.waitFor(() => expect(native.resumed).toEqual(['configure']))
    run.port.request('stop-configure', 'stopRunning', { operationId })
    expect(await waitForResult(run.port, operationId)).toMatchObject({
      operation: { lifecycle: 'stopped' },
      result: { steps: [{ status: 'stopped' }, { status: 'not_started' }, { status: 'not_started' }] },
    })
    expect(native.calls).toHaveLength(1)
  })

  it('invalidates approval when a consulted preset include changes before dispatch', async () => {
    const native = nativeFactory()
    const run = harness({ backend: 'cmake-gcc', processFactory: native.factory })
    const { operationId } = run.submit() as { operationId: string }
    const awaiting = await waitForLifecycle(run.port, operationId, 'awaiting_confirmation')
    writeFileSync(join(run.projectRoot, 'included-presets.json'), '{"changed":true}')
    run.port.request('changed-input-confirm', 'confirmOperation', {
      operationId, planDigest: (awaiting['pending'] as { planDigest: string }).planDigest,
      decidedBy: 'user:test', sessionId: 's1', sessionTier: 'workspace_write',
    })
    await replyFor(run.port, 'changed-input-confirm')
    expect(await waitForResult(run.port, operationId)).toMatchObject({
      result: { outcome: 'blocked', failureCode: 'project_config_error' },
    })
    expect(native.calls).toHaveLength(0)
  })

  it('revalidates consulted presets after configure before preparing the build Job', async () => {
    const native = nativeFactory({ onConfigureExit: () => {
      writeFileSync(join(run.projectRoot, 'included-presets.json'), '{"changed":true}')
    } })
    const run = harness({ backend: 'cmake-gcc', processFactory: native.factory })
    const { operationId } = await submitAndConfirm(run)
    expect(await waitForResult(run.port, operationId)).toMatchObject({
      result: { outcome: 'partial_success', failureCode: 'project_config_error', artifacts: [] },
    })
    expect(native.calls).toHaveLength(1)
  })

  it('does not attribute a HEX from configure to the CMake build phase', async () => {
    const native = nativeFactory({ writeHex: false, onConfigureExit: () => {
      writeFileSync(join(run.snapshot.outputDirectory!, 'firmware.hex'), VALID_HEX)
    } })
    const run = harness({ backend: 'cmake-gcc', processFactory: native.factory })
    const { operationId } = await submitAndConfirm(run)
    expect(await waitForResult(run.port, operationId)).toMatchObject({
      result: { outcome: 'unverified', artifacts: [] },
      attempt: { facts: { hex: null } },
    })
    expect(native.resumed).toEqual(['configure', 'build'])
  })

  it('blocks IAR dispatch when the declared output directory becomes a junction', async () => {
    const native = nativeFactory()
    const run = harness({ backend: 'iar-ewarm', processFactory: native.factory })
    const { operationId } = run.submit() as { operationId: string }
    const awaiting = await waitForLifecycle(run.port, operationId, 'awaiting_confirmation')
    const outside = mkdtempSync(join(tmpdir(), 'iar-output-junction-'))
    roots.push(outside)
    symlinkSync(outside, run.snapshot.outputDirectory!, 'junction')
    run.port.request('linked-output-confirm', 'confirmOperation', {
      operationId, planDigest: (awaiting['pending'] as { planDigest: string }).planDigest,
      decidedBy: 'user:test', sessionId: 's1', sessionTier: 'workspace_write',
    })
    await replyFor(run.port, 'linked-output-confirm')
    expect(await waitForResult(run.port, operationId)).toMatchObject({
      result: { outcome: 'blocked', failureCode: 'project_config_error', artifacts: [] },
    })
    expect(native.calls).toHaveLength(0)
  })

  it('reports an IAR native compiler error and leaves existing HEX out of the result', async () => {
    const native = nativeFactory({ buildExit: 1, writeHex: false })
    const run = harness({ backend: 'iar-ewarm', processFactory: native.factory })
    mkdirSync(run.snapshot.outputDirectory!)
    writeFileSync(join(run.snapshot.outputDirectory!, 'firmware.hex'), VALID_HEX)
    const { operationId } = await submitAndConfirm(run)
    expect(await waitForResult(run.port, operationId)).toMatchObject({
      result: { outcome: 'failed', processExit: { exitCode: 1 }, artifacts: [] },
      attempt: { facts: { diagnostics: { phase: 'build', first: { severity: 'error',
        message: 'Error[Pe020]: identifier is undefined' } }, hex: null } },
    })
  })

  it('passes the host system drive to IAR and preserves a driver failure with zero compiler errors', async () => {
    vi.stubEnv('SystemDrive', 'C:')
    try {
      const native = nativeFactory({ buildExit: 1, writeHex: false,
        iarBuildLog: 'Total number of errors: 0\nTotal number of warnings: 0\nBuild failed\n' })
      const run = harness({ backend: 'iar-ewarm', processFactory: native.factory })
      const { operationId } = await submitAndConfirm(run)
      expect(native.calls[0]?.env['SystemDrive']).toBe('C:')
      expect(await waitForResult(run.port, operationId)).toMatchObject({
        result: { outcome: 'failed', processExit: { exitCode: 1 }, artifacts: [] },
        attempt: { facts: { diagnostics: {
          phase: 'build', errors: 0, warnings: 0, first: { severity: 'error', message: 'Build failed' },
          logEvidenceId: 'ev-log-' + operationId,
        } } },
      })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.each([
    { backend: 'cmake-gcc', stale: false, keepDepfiles: false, writeHex: true, gap: 'no-dependency-files' },
    { backend: 'cmake-gcc', stale: true, keepDepfiles: true, writeHex: true, gap: null },
    { backend: 'iar-ewarm', stale: true, keepDepfiles: false, writeHex: false, gap: 'iar-native-dependency-evidence-unavailable' },
    { backend: 'iar-ewarm', stale: false, keepDepfiles: false, writeHex: true, gap: 'iar-native-dependency-evidence-unavailable' },
  ] as const)('fails closed for $backend with stale=$stale and depfiles=$keepDepfiles', async ({ backend, stale, keepDepfiles, writeHex, gap }) => {
    const native = nativeFactory({ writeHex, keepDepfiles })
    const run = harness({ backend, processFactory: native.factory })
    if (stale) {
      mkdirSync(run.snapshot.outputDirectory!)
      const path = join(run.snapshot.outputDirectory!, 'firmware.hex')
      writeFileSync(path, VALID_HEX)
      utimesSync(path, 1, 1)
    }
    const { operationId } = await submitAndConfirm(run)
    const result = await waitForResult(run.port, operationId)
    expect(result).toMatchObject({
      buildToolchain: backend,
      result: { outcome: 'unverified', artifacts: [] },
      attempt: { facts: { coverage: { gap }, hex: stale ? null : 'output/firmware.hex' } },
    })
    if (backend === 'iar-ewarm') {
      expect(native.calls.map(call => call.args)).toEqual([['Firmware Demo.ewp', '-make', 'Debug Board', '-log', 'all']])
    }
  })
})

describe('Keil UV4 builds', () => {
  it('runs the confirmed command, ingests the converged log and leaves native output in place', async () => {
    const run = harness({ uv4: { exitCode: 1 } })
    const { operationId, pending, confirm } = await submitAndConfirm(run)
    expect(confirm).toMatchObject({ ok: true, result: { lifecycle: 'running' } })
    const archiveDir = BuildArchive.pathFor(run.projectRoot, operationId)
    const args = ['-r', 'Firmware Demo.uvprojx', '-t', KEIL_TARGET, '-j0', '-o', join(archiveDir, 'uv4.log')]
    expect(pending?.['plan']).toMatchObject({
      argv: args,
      expectedArtifacts: [],
      inputSnapshot: {
        linker: { script: '(unresolved)' },
        coverage: { gaps: expect.arrayContaining(['keil-native-build-evidence-unavailable']) },
      },
    })
    const read = await waitForResult(run.port, operationId)
    expect(lastBuildRequest).toMatchObject({ args, cwd: run.snapshot.cwd, restrictedToken: 1n })
    expect(lastBuildRequest?.env['BUILD_DIR']).toBeUndefined()
    expect(read).toMatchObject({
      buildToolchain: 'keil-mdk',
      operation: { lifecycle: 'ended' },
      occupancy: { state: 'released' },
      result: { outcome: 'unverified', termination: 'completed', processExit: { exitCode: 1 }, artifacts: [] },
      attempt: { facts: {
        evidenceGaps: expect.arrayContaining(['keil-native-build-evidence-unavailable']),
        diagnostics: { phase: 'build', errors: 0, warnings: 1, logEvidenceId: 'ev-log-' + operationId },
      } },
      logs: [expect.objectContaining({ text: UV4_LOG })],
    })
    expect(readFileSync(join(archiveDir, 'build.log'), 'utf8')).toBe(UV4_LOG)
    expect(readFileSync(join(archiveDir, 'uv4.log'), 'utf8')).toBe(UV4_LOG)
    expect(readFileSync(join(run.snapshot.cwd, 'Objects', 'firmware.hex'), 'utf8')).toBe(VALID_HEX)
  })

  it.each([
    { exitCode: 0, outcome: 'unverified', step: 'succeeded' },
    { exitCode: 2, outcome: 'failed', step: 'failed' },
    { exitCode: 3, outcome: 'failed', step: 'failed' },
    { exitCode: undefined, outcome: 'unverified', step: 'unknown' },
  ])('classifies UV4 exit $exitCode as $outcome', async ({ exitCode, outcome, step }) => {
    const run = harness({ uv4: exitCode === undefined ? {} : { exitCode } })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect(read['result']).toMatchObject({ outcome, artifacts: [], steps: [expect.objectContaining({ status: step }), expect.anything()] })
    const result = read['result'] as Record<string, unknown>
    expect(result['processExit']).toEqual(exitCode === undefined ? undefined : { exitCode })
    expect(read['occupancy']).toMatchObject({ state: 'released' })
  })

  it('leaves the UV4 log unread while the Job still has live processes', async () => {
    const run = harness({ uv4: { exitCode: 0, activeProcesses: 1 } })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect(read).toMatchObject({ operation: { lifecycle: 'result_unknown' }, occupancy: { state: 'release_pending' }, logs: [] })
    expect(run.port.sent).not.toContainEqual(expect.objectContaining({ type: 'build-job-released', operationId }))
  })

  it('records a UV4 failure even when result.json cannot be written', async () => {
    const run = harness({
      uv4: {
        exitCode: 2,
        writeLog: path => {
          writeFileSync(path, '2 Error(s)\r\n')
          mkdirSync(join(dirname(path), 'result.json'))
        },
      },
    })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect(read).toMatchObject({
      result: { outcome: 'failed', processExit: { exitCode: 2 } },
      attempt: { facts: { archiveVerified: false } },
    })
  })

  it.each([
    { name: 'missing', writeLog: (_path: string) => {}, gap: 'keil-uv4-log-missing' },
    { name: 'a directory', writeLog: (path: string) => { mkdirSync(path) }, gap: 'keil-uv4-log-unsafe' },
    {
      name: 'hard-linked to an input file',
      writeLog: (path: string) => { linkSync(join(dirname(path), '..', '..', '..', '..', 'Src', 'main.c'), path) },
      gap: 'keil-uv4-log-unsafe',
    },
  ])('skips ingestion when the UV4 log is $name', async ({ writeLog, gap }) => {
    const run = harness({ uv4: { exitCode: 0, writeLog } })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect(read).toMatchObject({
      result: { outcome: 'unverified' },
      attempt: { facts: { evidenceGaps: expect.arrayContaining([gap]) } },
      logs: [],
    })
  })

  it('caps the bytes copied from an oversized UV4 log', async () => {
    const run = harness({
      uv4: { exitCode: 0, writeLog: path => writeFileSync(path, 'x'.repeat(512 * 1024) + 'omitted tail') },
    })
    const { operationId } = await submitAndConfirm(run)
    const read = await waitForResult(run.port, operationId)
    expect(read).toMatchObject({
      result: { outcome: 'unverified' },
      attempt: { facts: { evidenceGaps: expect.arrayContaining(['keil-uv4-log-truncated']) } },
      logs: [expect.objectContaining({ text: expect.stringContaining('UV4 log truncated') })],
    })
    const log = readFileSync(join(BuildArchive.pathFor(run.projectRoot, operationId), 'build.log'), 'utf8')
    expect(log).toMatch(/^x{524288}\n/u)
    expect(log).not.toContain('omitted tail')
  })
})

describe('stop and recovery', () => {
  it('cancels a waiting operation before dispatch', async () => {
    const run = harness({ behavior: { hang: true, ignoreStop: true }, stopDeadlineMs: 20 })
    const first = await submitAndConfirm(run)
    await run.port.spanFor('build-job-prepared')
    const second = run.submit({ requestId: 'req-waiting01' })
    const waitingId = String(second['operationId'])
    expect(second).toMatchObject({ lifecycle: 'waiting' })
    run.port.request('cancel-1', 'cancelWaiting', { operationId: waitingId })
    expect(run.port.reply('cancel-1')).toMatchObject({ ok: true, result: { lifecycle: 'cancelled' } })
    const read = await readOperation(run.port, waitingId)
    expect(read['result']).toMatchObject({ outcome: 'not_evaluated', termination: 'cancelled' })
    // 已派发的操作不能当等待项取消。
    run.port.request('cancel-2', 'cancelWaiting', { operationId: first.operationId })
    expect(run.port.reply('cancel-2')).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT' })
  })

  it('lets cancel win over an in-flight confirmation without creating an attempt', async () => {
    const gate = deferred()
    const entered = deferred()
    let blocked = false
    const run = harness({
      settleBaseline: () => {
        if (blocked) return Promise.resolve()
        blocked = true
        entered.resolve()
        return gate.promise
      },
    })
    const receipt = run.submit({})
    const operationId = String(receipt['operationId'])
    const awaiting = await waitForLifecycle(run.port, operationId, 'awaiting_confirmation')
    const pending = awaiting['pending'] as Record<string, unknown>
    run.port.request('confirm-a', 'confirmOperation', {
      operationId, planDigest: pending['planDigest'], decidedBy: 'user:test',
      sessionId: 's1', sessionTier: 'workspace_write',
    })
    await entered.promise
    run.port.request('cancel-race', 'cancelWaiting', { operationId })
    expect(run.port.reply('cancel-race')).toMatchObject({ ok: true, result: { lifecycle: 'cancelled' } })
    gate.resolve()
    // 取消先赢：在途确认不能落成执行尝试，也不能改动取消结论。
    expect(await replyFor(run.port, 'confirm-a')).toMatchObject({ ok: false, code: 'INVALID_ARGUMENT' })
    const read = await readOperation(run.port, operationId)
    expect((read['operation'] as Record<string, unknown>)['lifecycle']).toBe('cancelled')
    expect(read['attempt']).toBeUndefined()
    expect(read['pending']).toBeUndefined()
    expect(lastBuildRequest).toBeUndefined()
  })

  it('cancels an awaiting operation and releases the pending plan and enforcement', async () => {    let disposed = 0
    const run = harness({ onEnforcementDispose: () => { disposed += 1 } })
    const receipt = run.submit({})
    const operationId = String(receipt['operationId'])
    await waitForLifecycle(run.port, operationId, 'awaiting_confirmation')
    run.port.request('cancel-awaiting', 'cancelWaiting', { operationId })
    expect(run.port.reply('cancel-awaiting')).toMatchObject({ ok: true, result: { lifecycle: 'cancelled' } })
    const read = await readOperation(run.port, operationId)
    expect((read['operation'] as Record<string, unknown>)['lifecycle']).toBe('cancelled')
    expect(read['pending']).toBeUndefined()
    expect((read['result'] as Record<string, unknown>)['termination']).toBe('cancelled')
    expect(disposed).toBeGreaterThan(0)
  })

  it('stops a running build and reports the stopped lifecycle', async () => {
    const run = harness({ behavior: { hang: true } })
    const { operationId } = await submitAndConfirm(run)
    await run.port.spanFor('build-job-prepared')
    run.port.request('stop-1', 'stopRunning', { operationId })
    expect(run.port.reply('stop-1')).toMatchObject({ ok: true, result: { stopping: true } })
    const read = await waitForResult(run.port, operationId)
    expect((read['operation'] as Record<string, unknown>)['lifecycle']).toBe('stopped')
    // 派发先赢：只产生一次执行尝试与一条结果，dispatchSeq 只递增一次。
    expect((read['operation'] as Record<string, unknown>)['dispatchSeq']).toBe(1)
    expect((read['result'] as Record<string, unknown>)['termination']).toBe('stopped')
    expect((read['results'] as unknown[]).length).toBe(1)
  })

  it('turns an unconfirmed stop into result_unknown and keeps the project occupied', async () => {
    const run = harness({ behavior: { hang: true, ignoreStop: true }, stopDeadlineMs: 30 })
    const { operationId } = await submitAndConfirm(run)
    await run.port.spanFor('build-job-prepared')
    run.port.request('stop-2', 'stopRunning', { operationId })
    const read = await waitForResult(run.port, operationId)
    expect((read['operation'] as Record<string, unknown>)['lifecycle']).toBe('result_unknown')
    expect((read['occupancy'] as Record<string, unknown>)['state']).toBe('release_pending')
    // 停止超时是“停止未确认”，不是一般的结果丢失。
    expect((read['recovery'] as { projection?: { reason?: string; occupancyDecision?: string } }).projection)
      .toMatchObject({ reason: 'stop_unconfirmed', occupancyDecision: 'keep' })
    expect(read['result']).toBeUndefined()
    const second = run.submit({ requestId: 'req-second01' })
    expect(second).toMatchObject({ lifecycle: 'waiting' })
  })

  it('rechecks a result_unknown operation only with release evidence', async () => {
    const run = harness({ behavior: { hang: true, ignoreStop: true }, stopDeadlineMs: 30 })
    const { operationId } = await submitAndConfirm(run)
    await run.port.spanFor('build-job-prepared')
    run.port.request('stop-3', 'stopRunning', { operationId })
    await waitForResult(run.port, operationId)
    run.port.request('release-1', 'confirmResourcesReleased', { operationId, evidence: 'job-active-processes:0' })
    expect(run.port.reply('release-1')).toMatchObject({ ok: true, result: { released: true } })
    const read = await readOperation(run.port, operationId)
    expect((read['occupancy'] as Record<string, unknown>)['state']).toBe('released')
    expect((read['recovery'] as Record<string, unknown>)['verification']).toMatchObject({ conclusion: 'undecidable' })
    expect((read['result'] as Record<string, unknown>)['outcome']).toBe('unknown')
  })
})
