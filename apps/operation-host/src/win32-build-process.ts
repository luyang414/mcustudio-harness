import { createRequire } from 'node:module'
import { buildCommandLine, buildEnvironmentBlock } from '@agent-desktop/sandbox'
import type Koffi from 'koffi'
import { dirname } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { BuildPreparationUncertain, type BuildProcessFactory, type BuildRequest, type BuildProcessResult, type PreparedBuild } from './build-scheduler.js'

type KoffiApi = typeof Koffi
type NativePtr = ReturnType<KoffiApi['pointer']>
type NativeHandle = bigint

const require = createRequire(import.meta.url)
const koffi = require('koffi') as KoffiApi
const kernel = koffi.load('kernel32.dll')
const PVOID = koffi.pointer('void')
const PPVOID = koffi.pointer(PVOID)
const STARTUPINFOW = koffi.struct('MCU_OPERATION_STARTUPINFOW', {
  cb: 'uint32', lpReserved: 'str16', lpDesktop: 'str16', lpTitle: 'str16',
  dwX: 'uint32', dwY: 'uint32', dwXSize: 'uint32', dwYSize: 'uint32',
  dwXCountChars: 'uint32', dwYCountChars: 'uint32', dwFillAttribute: 'uint32', dwFlags: 'uint32',
  wShowWindow: 'uint16', cbReserved2: 'uint16', lpReserved2: koffi.pointer('uint8'),
  hStdInput: PVOID, hStdOutput: PVOID, hStdError: PVOID,
})
const STARTUPINFOEXW = koffi.struct('MCU_OPERATION_STARTUPINFOEXW', { startupInfo: STARTUPINFOW, attributeList: PVOID })
const PROCESS_INFORMATION = koffi.struct('MCU_OPERATION_PROCESS_INFORMATION', {
  hProcess: PVOID, hThread: PVOID, dwProcessId: 'uint32', dwThreadId: 'uint32',
})
const SECURITY_ATTRIBUTES = koffi.struct('MCU_OPERATION_SECURITY_ATTRIBUTES', {
  nLength: 'uint32', lpSecurityDescriptor: PVOID, bInheritHandle: 'int',
})
const bind = (name: string, result: NativePtr | string, args: Array<NativePtr | string>): unknown => kernel.func('__stdcall', name, result, args)
const createPipe = bind('CreatePipe', 'int', [PPVOID, PPVOID, PVOID, 'uint32']) as (read: NativeHandle, write: NativeHandle, attributes: NativeHandle, size: number) => number
const setHandleInformation = bind('SetHandleInformation', 'int', [PVOID, 'uint32', 'uint32']) as (handle: NativeHandle, mask: number, flags: number) => number
const createProcess = bind('CreateProcessW', 'int', [
  'str16', PVOID, PVOID, PVOID, 'int', 'uint32', PVOID, 'str16',
  koffi.pointer(STARTUPINFOEXW), koffi.pointer(PROCESS_INFORMATION),
]) as (app: string, command: Buffer, processAttributes: null, threadAttributes: null, inherit: number,
  flags: number, env: Buffer, cwd: string, startup: NativePtr, processInfo: NativePtr) => number
const createProcessAsUser = bind('CreateProcessAsUserW', 'int', [
  PVOID, 'str16', PVOID, PVOID, PVOID, 'int', 'uint32', PVOID, 'str16',
  koffi.pointer(STARTUPINFOEXW), koffi.pointer(PROCESS_INFORMATION),
]) as (token: NativeHandle, app: string, command: Buffer, processAttributes: null, threadAttributes: null,
  inherit: number, flags: number, env: Buffer, cwd: string, startup: NativePtr, processInfo: NativePtr) => number
const createJobObject = bind('CreateJobObjectW', PVOID, [PVOID, 'str16']) as (attributes: NativeHandle, name: null) => NativeHandle
const setInformationJobObject = bind('SetInformationJobObject', 'int', [PVOID, 'int', PVOID, 'uint32']) as (job: NativeHandle, kind: number, info: Buffer, size: number) => number
const initializeAttributes = bind('InitializeProcThreadAttributeList', 'int', [PVOID, 'uint32', 'uint32', PVOID]) as (list: Buffer | null, count: number, flags: number, size: Buffer) => number
const updateAttribute = bind('UpdateProcThreadAttribute', 'int', [PVOID, 'uint32', 'size_t', PVOID, 'size_t', PVOID, PVOID]) as
  (list: Buffer, flags: number, attribute: number, value: Buffer, size: number, previous: null, returned: null) => number
const deleteAttributes = bind('DeleteProcThreadAttributeList', 'void', [PVOID]) as (list: Buffer) => void
const resumeThread = bind('ResumeThread', 'uint32', [PVOID]) as (thread: NativeHandle) => number
const terminateJobObject = bind('TerminateJobObject', 'int', [PVOID, 'uint32']) as (job: NativeHandle, code: number) => number
const closeHandle = bind('CloseHandle', 'int', [PVOID]) as (handle: NativeHandle) => number
const waitForSingleObject = bind('WaitForSingleObject', 'uint32', [PVOID, 'uint32']) as (handle: NativeHandle, ms: number) => number
const getExitCodeProcess = bind('GetExitCodeProcess', 'int', [PVOID, koffi.pointer('uint32')]) as (process: NativeHandle, code: NativePtr) => number
const getLastError = bind('GetLastError', 'uint32', []) as () => number
const peekNamedPipe = bind('PeekNamedPipe', 'int', [PVOID, PVOID, 'uint32', PVOID, koffi.pointer('uint32'), PVOID]) as (...args: any[]) => number
const readFile = bind('ReadFile', 'int', [PVOID, PVOID, 'uint32', koffi.pointer('uint32'), PVOID]) as (...args: any[]) => number
const queryJob = bind('QueryInformationJobObject', 'int', [PVOID, 'int', PVOID, 'uint32', PVOID]) as (job: NativeHandle, kind: number, info: Buffer, size: number, returned: NativePtr) => number

const NULL = 0n
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
const JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION = 1
const CREATE_SUSPENDED = 0x4
const CREATE_UNICODE_ENVIRONMENT = 0x400
const CREATE_NO_WINDOW = 0x08000000
const STARTF_USESTDHANDLES = 0x100
const HANDLE_FLAG_INHERIT = 0x1
const WAIT_OBJECT_0 = 0
const WAIT_FAILED = 0xffffffff
const ERROR_BROKEN_PIPE = 109
const PROC_THREAD_ATTRIBUTE_HANDLE_LIST = 0x00020002
const PROC_THREAD_ATTRIBUTE_JOB_LIST = 0x0002000d
const EXTENDED_STARTUPINFO_PRESENT = 0x00080000

function fail(action: string): never {
  throw new Error(`${action} failed (win32=${getLastError()})`)
}

function validHandle(handle: NativeHandle | null | undefined): handle is NativeHandle {
  return handle !== null && handle !== undefined && handle !== NULL && handle !== -1n
}

function pointerSlot(type: NativePtr): NativePtr {
  return koffi.alloc(type, 1) as NativePtr
}

function decodeHandle(slot: NativePtr): NativeHandle {
  return koffi.decode(slot, PVOID) as NativeHandle
}

function createInheritedPipe(): { read: NativeHandle; write: NativeHandle } {
  const attributes = koffi.alloc(SECURITY_ATTRIBUTES, 1) as NativePtr
  const readSlot = pointerSlot(PVOID)
  const writeSlot = pointerSlot(PVOID)
  let read: NativeHandle | undefined
  let write: NativeHandle | undefined
  try {
    koffi.encode(attributes, SECURITY_ATTRIBUTES, { nLength: SECURITY_ATTRIBUTES.size, lpSecurityDescriptor: NULL, bInheritHandle: 1 })
    if (createPipe(readSlot as unknown as NativeHandle, writeSlot as unknown as NativeHandle, attributes as unknown as NativeHandle, 0) === 0) fail('CreatePipe')
    read = decodeHandle(readSlot)
    write = decodeHandle(writeSlot)
    if (!validHandle(read) || !validHandle(write)) throw new Error('CreatePipe returned an invalid handle')
    return { read, write }
  } catch (error) {
    if (validHandle(read)) closeHandle(read)
    if (validHandle(write)) closeHandle(write)
    throw error
  } finally {
    koffi.free(writeSlot)
    koffi.free(readSlot)
    koffi.free(attributes)
  }
}

function clearInherit(handle: NativeHandle): void {
  if (setHandleInformation(handle, HANDLE_FLAG_INHERIT, 0) === 0) fail('SetHandleInformation(clear inherit)')
}

function handleList(handles: readonly NativeHandle[]): Buffer {
  const buffer = Buffer.alloc(handles.length * 8)
  handles.forEach((handle, index) => buffer.writeBigUInt64LE(handle, index * 8))
  return buffer
}

function createSuspendedChild(request: BuildRequest, job: NativeHandle, stdio: readonly [NativeHandle, NativeHandle, NativeHandle]) {
  const handles = handleList(stdio)
  const jobs = handleList([job])
  const sizeSlot = Buffer.alloc(8)
  initializeAttributes(null, 2, 0, sizeSlot)
  const size = Number(sizeSlot.readBigUInt64LE())
  if (size < 1 || size > 65536) fail('InitializeProcThreadAttributeList(size)')
  const attributes = Buffer.alloc(size)
  if (initializeAttributes(attributes, 2, 0, sizeSlot) === 0) fail('InitializeProcThreadAttributeList')
  const startup = koffi.alloc(STARTUPINFOEXW, 1) as NativePtr
  const processInfo = koffi.alloc(PROCESS_INFORMATION, 1) as NativePtr
  try {
    if (updateAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles, handles.length, null, null) === 0) fail('UpdateProcThreadAttribute(handles)')
    if (updateAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs, jobs.length, null, null) === 0) fail('UpdateProcThreadAttribute(Job)')
    koffi.encode(startup, STARTUPINFOEXW, {
      startupInfo: {
        cb: STARTUPINFOEXW.size, lpReserved: null, lpDesktop: null, lpTitle: null,
        dwX: 0, dwY: 0, dwXSize: 0, dwYSize: 0, dwXCountChars: 0, dwYCountChars: 0,
        dwFillAttribute: 0, dwFlags: STARTF_USESTDHANDLES, wShowWindow: 0, cbReserved2: 0, lpReserved2: null,
        hStdInput: stdio[0], hStdOutput: stdio[1], hStdError: stdio[2],
      },
      attributeList: attributes,
    })
    const command = Buffer.from(`${buildCommandLine(request.executable, request.args)}\0`, 'utf16le')
    if (command.length > 65534) throw new Error('build command line is too long')
    const environment = createEnvironment(request.executable, request.env)
    const flags = CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT
    // 有受限令牌就以该令牌启动：Make 配方只能在 ACL 授予的工程目录与临时目录内写入。
    const created = request.restrictedToken === undefined
      ? createProcess(request.executable, command, null, null, 1, flags, environment, request.cwd, startup, processInfo)
      : createProcessAsUser(request.restrictedToken, request.executable, command, null, null, 1, flags, environment, request.cwd, startup, processInfo)
    if (created === 0) fail('CreateProcess(CREATE_SUSPENDED build)')
    return koffi.decode(processInfo, PROCESS_INFORMATION) as { hProcess: NativeHandle; hThread: NativeHandle; dwProcessId: number }
  } finally {
    deleteAttributes(attributes)
    handles.fill(0)
    jobs.fill(0)
    koffi.free(processInfo)
    koffi.free(startup)
  }
}

function activeProcessCount(job: NativeHandle): number {
  const information = Buffer.alloc(48)
  const returned = pointerSlot(koffi.pointer('uint32'))
  try {
    if (queryJob(job, JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION, information, information.length, returned) === 0) fail('QueryInformationJobObject')
    return information.readUInt32LE(40)
  } finally {
    koffi.free(returned)
  }
}

function drainPipe(handle: NativeHandle, onChunk: (bytes: Buffer) => void): void {
  for (let i = 0; i < 8; i += 1) {
    const available = pointerSlot(koffi.pointer('uint32'))
    try {
      if (peekNamedPipe(handle, NULL, 0, NULL, available, NULL) === 0) {
        if (getLastError() === ERROR_BROKEN_PIPE) return
        fail('PeekNamedPipe')
      }
      const count = Math.min(koffi.decode(available, 'uint32') as number, 64 * 1024)
      if (count === 0) return
      const buffer = Buffer.allocUnsafe(count)
      const bytesRead = pointerSlot(koffi.pointer('uint32'))
      try {
        if (readFile(handle, buffer, count, bytesRead, NULL) === 0) {
          if (getLastError() === ERROR_BROKEN_PIPE) return
          fail('ReadFile')
        }
        const actual = koffi.decode(bytesRead, 'uint32') as number
        if (actual === 0) return
        onChunk(buffer.subarray(0, actual))
      } finally {
        koffi.free(bytesRead)
      }
    } finally {
      koffi.free(available)
    }
  }
}

function createEnvironment(executable: string, extra: Record<string, string>): Buffer {
  const env: Record<string, string> = {}
  for (const key of ['SystemRoot', 'WINDIR', 'ComSpec', 'TEMP', 'TMP', 'USERPROFILE']) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  env['PATH'] = [dirname(executable), process.env['SystemRoot'] && `${process.env['SystemRoot']}\\System32`].filter(Boolean).join(';')
  // 白名单变量的实际值来自配置快照登记；只允许覆盖，不允许改名或夹带新键。
  // TEMP/TMP 必须可覆盖：受限令牌只获准写沙箱临时目录，沿用宿主临时目录会被拒绝。
  for (const [name, value] of Object.entries(extra)) {
    if (name === 'PATH' || name === 'SystemRoot' || name === 'WINDIR' || name === 'ComSpec' || name === 'USERPROFILE') continue
    env[name] = value
  }
  return buildEnvironmentBlock(env)
}

async function delay(ms: number): Promise<void> {
  await new Promise<void>(resolve => setTimeout(resolve, ms))
}

function prepareWindowsBuild(request: BuildRequest, onOutput: (stream: 'stdout' | 'stderr', text: string) => void): PreparedBuild {
  const owned = new Set<NativeHandle>()
  let job: NativeHandle | undefined
  let processHandle: NativeHandle | undefined
  let threadHandle: NativeHandle | undefined
  let stdinRead: NativeHandle | undefined
  let stdinWrite: NativeHandle | undefined
  let stdoutRead: NativeHandle | undefined
  let stdoutWrite: NativeHandle | undefined
  let stderrRead: NativeHandle | undefined
  let stderrWrite: NativeHandle | undefined
  let closed = false

  const closeOwned = (): void => {
    if (closed) return
    closed = true
    for (const handle of owned) if (validHandle(handle)) closeHandle(handle)
    owned.clear()
  }
  try {
    job = createJobObject(NULL, null)
    if (!validHandle(job)) fail('CreateJobObjectW')
    owned.add(job)
    const jobInfo = Buffer.alloc(144)
    jobInfo.writeUInt32LE(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, 16)
    if (setInformationJobObject(job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, jobInfo, jobInfo.length) === 0) fail('SetInformationJobObject')

    const stdinPipe = createInheritedPipe()
    stdinRead = stdinPipe.read; stdinWrite = stdinPipe.write
    owned.add(stdinRead).add(stdinWrite)
    const stdoutPipe = createInheritedPipe()
    stdoutRead = stdoutPipe.read; stdoutWrite = stdoutPipe.write
    owned.add(stdoutRead).add(stdoutWrite)
    const stderrPipe = createInheritedPipe()
    stderrRead = stderrPipe.read; stderrWrite = stderrPipe.write
    owned.add(stderrRead).add(stderrWrite)
    clearInherit(stdinWrite)
    clearInherit(stdoutRead)
    clearInherit(stderrRead)

      const info = createSuspendedChild(request, job, [stdinRead, stdoutWrite, stderrWrite])
      processHandle = info.hProcess; threadHandle = info.hThread
      if (validHandle(processHandle)) owned.add(processHandle)
      if (validHandle(threadHandle)) owned.add(threadHandle)
      if (!validHandle(processHandle) || !validHandle(threadHandle)) throw new Error('CreateProcessW returned invalid process handles')

      for (const handle of [stdinRead, stdinWrite, stdoutWrite, stderrWrite]) {
        closeHandle(handle)
        owned.delete(handle)
      }
      stdinRead = undefined; stdinWrite = undefined; stdoutWrite = undefined; stderrWrite = undefined

      let resumed = false
      let stopDeadline: number | undefined
      let waitPromise: Promise<BuildProcessResult> | undefined
      const result: PreparedBuild = {
        pid: info.dwProcessId,
        jobHandle: job.toString(),
        resume: () => {
          if (resumed) return
          const previous = resumeThread(threadHandle!)
          if (previous === WAIT_FAILED) fail('ResumeThread')
          resumed = true
          closeHandle(threadHandle!)
          owned.delete(threadHandle!)
          threadHandle = undefined
        },
        stop: () => {
          stopDeadline ??= Date.now() + 1500
          if (job !== undefined && terminateJobObject(job, 137) === 0) fail('TerminateJobObject')
        },
        wait: () => {
          waitPromise ??= (async () => {
            const stdout = new StringDecoder('utf8')
            const stderr = new StringDecoder('utf8')
            let rootExited = false
            let exitCode = -1
            let exitDeadline = 0
            while (true) {
              const pump = (): void => {
                drainPipe(stdoutRead!, bytes => onOutput('stdout', stdout.write(bytes)))
                drainPipe(stderrRead!, bytes => onOutput('stderr', stderr.write(bytes)))
              }
              pump()
              if (!rootExited) {
                const wait = waitForSingleObject(processHandle!, 0)
                if (wait === WAIT_FAILED) fail('WaitForSingleObject(build)')
                rootExited = wait === WAIT_OBJECT_0
                if (rootExited) {
                  const codeSlot = pointerSlot(koffi.pointer('uint32'))
                  try {
                    if (getExitCodeProcess(processHandle!, codeSlot) === 0) fail('GetExitCodeProcess')
                    exitCode = koffi.decode(codeSlot, 'uint32') as number
                  } finally {
                    koffi.free(codeSlot)
                  }
                  exitDeadline = Date.now() + 1500
                }
              }
              if (rootExited || (stopDeadline !== undefined && Date.now() >= stopDeadline)) {
                const active = activeProcessCount(job!)
                if (active === 0 || Date.now() >= (stopDeadline ?? exitDeadline)) {
                  pump()
                  onOutput('stdout', stdout.end())
                  onOutput('stderr', stderr.end())
                  return { ...(rootExited ? { exitCode } : {}), activeProcesses: active }
                }
              }
              await delay(15)
            }
          })()
          return waitPromise
        },
        close: closeOwned,
      }
      return result
  } catch (error) {
    try {
      if (validHandle(job) && activeProcessCount(job) !== 0) {
        terminateJobObject(job, 1)
        if (validHandle(processHandle)) waitForSingleObject(processHandle, 500)
        if (activeProcessCount(job) !== 0) throw new Error('build Job still has active processes')
      }
    } catch (cause) {
      throw new BuildPreparationUncertain('could not confirm build process release after failed preparation', { cause })
    } finally {
      closeOwned()
    }
    throw error
  }
}

export function createWindowsBuildProcessFactory(): BuildProcessFactory {
  return {
    async prepare(request, onOutput) {
      if (process.platform !== 'win32') throw new Error('Windows Job build execution is unavailable on this platform')
      return prepareWindowsBuild(request, onOutput)
    },
  }
}
