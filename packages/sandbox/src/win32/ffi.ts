/**
 * Win32 FFI 绑定表：ACL / 受限令牌 / 进程创建。
 *
 * 移植自 DSH `sandbox-windows-acl/src/ffi.ts` 与 `win32-process/src/{ffi,abi}.ts`（MIT，DSH-003），
 * 调用顺序与结构体布局未改动；差异只有两点，均在本文件显式登记：
 *  1. koffi 只是**可选**后端：懒加载，不在 package.json 声明依赖。缺失时抛
 *     `AclUnavailableError('ffi-missing')`，由 CommandExecutor 走显式降级，而不是静默无隔离执行。
 *  2. 不再绑定 `uv_get_osfhandle` / `control-stdio`：本项目用匿名管道捕获 stdio，不继承调用方 stdio。
 */

import { createRequire } from 'node:module'
import type Koffi from 'koffi'
import * as abi from './abi.js'
import { AclUnavailableError, Win32Error } from './errors.js'

type KoffiApi = typeof Koffi
type KoffiPtr = ReturnType<KoffiApi['pointer']>
type KoffiStruct = ReturnType<KoffiApi['struct']>

/** koffi 在 x64 上以 bigint 表示 PVOID；加品牌避免与普通数值混用。 */
declare const nativePointer: unique symbol
export type NativePtr = bigint & { readonly [nativePointer]: true }

const requireKoffi = createRequire(import.meta.url)

let cachedKoffi: KoffiApi | undefined
let loadFailure: unknown

function koffi(): KoffiApi {
  if (cachedKoffi !== undefined) return cachedKoffi
  if (loadFailure !== undefined) {
    throw new AclUnavailableError('ffi-missing', 'koffi 后端不可用', { cause: loadFailure })
  }
  try {
    cachedKoffi = requireKoffi('koffi') as KoffiApi
    return cachedKoffi
  } catch (error) {
    loadFailure = error
    throw new AclUnavailableError('ffi-missing', '未找到可选 FFI 后端 koffi', { cause: error })
  }
}

/** 只探测 FFI 是否可加载，不建立任何 Win32 绑定。 */
export function probeFfi(): { available: boolean; detail?: string } {
  try {
    koffi()
    return { available: true }
  } catch (error) {
    return { available: false, detail: error instanceof Error ? error.message : String(error) }
  }
}

interface FfiTypes {
  PVOID: KoffiPtr
  PPVOID: KoffiPtr
  STARTUPINFOW: KoffiStruct
  PROCESS_INFORMATION: KoffiStruct
}

let cachedTypes: FfiTypes | undefined

function ffiTypes(): FfiTypes {
  if (cachedTypes !== undefined) return cachedTypes
  const lib = koffi()
  const PVOID = lib.pointer('void')
  const PPVOID = lib.pointer(PVOID)
  const STARTUPINFOW = lib.struct('MCU_STARTUPINFOW', {
    cb: 'uint32',
    lpReserved: 'str16',
    lpDesktop: 'str16',
    lpTitle: 'str16',
    dwX: 'uint32',
    dwY: 'uint32',
    dwXSize: 'uint32',
    dwYSize: 'uint32',
    dwXCountChars: 'uint32',
    dwYCountChars: 'uint32',
    dwFillAttribute: 'uint32',
    dwFlags: 'uint32',
    wShowWindow: 'uint16',
    cbReserved2: 'uint16',
    lpReserved2: lib.pointer('uint8'),
    hStdInput: PVOID,
    hStdOutput: PVOID,
    hStdError: PVOID,
  })
  const PROCESS_INFORMATION = lib.struct('MCU_PROCESS_INFORMATION', {
    hProcess: PVOID,
    hThread: PVOID,
    dwProcessId: 'uint32',
    dwThreadId: 'uint32',
  })
  if (STARTUPINFOW.size !== abi.STARTUPINFOW_SIZE) {
    throw new Error(`STARTUPINFOW 布局不符：koffi=${STARTUPINFOW.size}，期望 ${abi.STARTUPINFOW_SIZE}`)
  }
  if (PROCESS_INFORMATION.size !== abi.PROCESS_INFORMATION_SIZE) {
    throw new Error(`PROCESS_INFORMATION 布局不符：koffi=${PROCESS_INFORMATION.size}，期望 ${abi.PROCESS_INFORMATION_SIZE}`)
  }
  cachedTypes = { PVOID, PPVOID, STARTUPINFOW, PROCESS_INFORMATION }
  return cachedTypes
}

/** 所有已绑定的 Win32 调用；每个进程一份。 */
export interface Win32Bindings {
  closeHandle(handle: NativePtr): number
  getLastError(): number
  formatMessageW(
    flags: number,
    source: null,
    messageId: number,
    languageId: number,
    buffer: Buffer,
    size: number,
    args: null,
  ): number
  openProcess(desiredAccess: number, inheritHandle: number, pid: number): NativePtr
  openProcessToken(process: NativePtr, desiredAccess: number, tokenHandle: NativePtr): number
  localAlloc(flags: number, bytes: number): NativePtr
  localFree(memory: NativePtr): NativePtr
  convertStringSidToSidW(stringSid: string, sid: NativePtr): number
  createWellKnownSid(type: number, domainSid: null, sid: NativePtr, size: NativePtr): number
  isValidSid(sid: NativePtr): number
  getLengthSid(sid: NativePtr): number
  copySid(length: number, destination: NativePtr, source: NativePtr): number
  getTokenInformation(token: NativePtr, cls: number, info: Buffer | null, length: number, needed: NativePtr): number
  setTokenInformation(token: NativePtr, cls: number, info: Buffer, length: number): number
  createRestrictedToken(
    existing: NativePtr,
    flags: number,
    disableCount: number,
    disableSids: null,
    deletePrivilegeCount: number,
    privilegesToDelete: null,
    restrictCount: number,
    restrictingSids: Buffer,
    newToken: NativePtr,
  ): number
  setEntriesInAclW(count: number, entries: Buffer, oldAcl: NativePtr | null, newAcl: NativePtr): number
  initializeAcl(acl: NativePtr, length: number, revision: number): number
  addMandatoryAce(acl: NativePtr, revision: number, aceFlags: number, policy: number, sid: NativePtr): number
  setNamedSecurityInfoW(
    path: string,
    objectType: number,
    information: number,
    owner: null,
    group: null,
    dacl: NativePtr | null,
    sacl: NativePtr | null,
  ): number
  getNamedSecurityInfoW(
    path: string,
    objectType: number,
    information: number,
    owner: NativePtr,
    group: NativePtr,
    dacl: NativePtr,
    sacl: NativePtr,
    descriptor: NativePtr,
  ): number
  getTempPathW(length: number, buffer: Buffer): number
  createFileW(
    fileName: string,
    desiredAccess: number,
    shareMode: number,
    attributes: null,
    creationDisposition: number,
    flagsAndAttributes: number,
    templateFile: null,
  ): NativePtr
  lockFileEx(
    file: NativePtr,
    flags: number,
    reserved: number,
    bytesLow: number,
    bytesHigh: number,
    overlapped: NativePtr,
  ): number
  unlockFileEx(
    file: NativePtr,
    reserved: number,
    bytesLow: number,
    bytesHigh: number,
    overlapped: NativePtr,
  ): number
  createPipe(readHandle: NativePtr, writeHandle: NativePtr, attributes: null, size: number): number
  setHandleInformation(handle: NativePtr, mask: number, flags: number): number
  createProcessAsUserW(
    token: NativePtr,
    applicationName: string | null,
    commandLine: string,
    processAttributes: null,
    threadAttributes: null,
    inheritHandles: number,
    creationFlags: number,
    environment: Buffer | null,
    currentDirectory: string | null,
    startupInfo: NativePtr,
    processInfo: NativePtr,
  ): number
  readFile(file: NativePtr, buffer: Buffer, count: number, bytesRead: NativePtr, overlapped: null): number
  peekNamedPipe(
    pipe: NativePtr,
    buffer: null,
    size: number,
    bytesRead: NativePtr | null,
    totalAvail: NativePtr,
    leftThisMessage: NativePtr | null,
  ): number
  waitForSingleObject(handle: NativePtr, milliseconds: number): number
  getExitCodeProcess(process: NativePtr, exitCode: NativePtr): number
  createJobObjectW(attributes: null, name: null): NativePtr
  setInformationJobObject(job: NativePtr, cls: number, information: Buffer, length: number): number
  assignProcessToJobObject(job: NativePtr, process: NativePtr): number
  resumeThread(thread: NativePtr): number
  terminateProcess(process: NativePtr, exitCode: number): number
  terminateJobObject(job: NativePtr, exitCode: number): number
}

let cachedBindings: Win32Bindings | undefined

function bindingTable(): Win32Bindings {
  if (cachedBindings !== undefined) return cachedBindings
  const lib = koffi()
  const { PVOID, PPVOID, STARTUPINFOW, PROCESS_INFORMATION } = ffiTypes()
  const kernel32 = lib.load('kernel32.dll')
  const advapi32 = lib.load('advapi32.dll')
  const bind = (library: typeof kernel32, name: string, result: KoffiPtr | string, args: Array<KoffiPtr | string>): unknown =>
    library.func('__stdcall', name, result, args)

  cachedBindings = {
    closeHandle: bind(kernel32, 'CloseHandle', 'int', [PVOID]),
    getLastError: bind(kernel32, 'GetLastError', 'uint32', []),
    formatMessageW: bind(kernel32, 'FormatMessageW', 'uint32', [
      'uint32', PVOID, 'uint32', 'uint32', PVOID, 'uint32', PVOID,
    ]),
    openProcess: bind(kernel32, 'OpenProcess', PVOID, ['uint32', 'int', 'uint32']),
    openProcessToken: bind(advapi32, 'OpenProcessToken', 'int', [PVOID, 'uint32', PPVOID]),
    localAlloc: bind(kernel32, 'LocalAlloc', PVOID, ['uint32', 'size_t']),
    localFree: bind(kernel32, 'LocalFree', PVOID, [PVOID]),
    convertStringSidToSidW: bind(advapi32, 'ConvertStringSidToSidW', 'int', ['str16', PPVOID]),
    createWellKnownSid: bind(advapi32, 'CreateWellKnownSid', 'int', ['int', PVOID, PVOID, lib.pointer('uint32')]),
    isValidSid: bind(advapi32, 'IsValidSid', 'int', [PVOID]),
    getLengthSid: bind(advapi32, 'GetLengthSid', 'uint32', [PVOID]),
    copySid: bind(advapi32, 'CopySid', 'int', ['uint32', PVOID, PVOID]),
    getTokenInformation: bind(advapi32, 'GetTokenInformation', 'int', [PVOID, 'int', PVOID, 'uint32', lib.pointer('uint32')]),
    setTokenInformation: bind(advapi32, 'SetTokenInformation', 'int', [PVOID, 'int', PVOID, 'uint32']),
    createRestrictedToken: bind(advapi32, 'CreateRestrictedToken', 'int', [
      PVOID, 'uint32', 'uint32', PVOID, 'uint32', PVOID, 'uint32', PVOID, PPVOID,
    ]),
    setEntriesInAclW: bind(advapi32, 'SetEntriesInAclW', 'uint32', ['uint32', PVOID, PVOID, PPVOID]),
    initializeAcl: bind(advapi32, 'InitializeAcl', 'int', [PVOID, 'uint32', 'uint32']),
    addMandatoryAce: bind(advapi32, 'AddMandatoryAce', 'int', [PVOID, 'uint32', 'uint32', 'uint32', PVOID]),
    setNamedSecurityInfoW: bind(advapi32, 'SetNamedSecurityInfoW', 'uint32', [
      'str16', 'int', 'uint32', PVOID, PVOID, PVOID, PVOID,
    ]),
    getNamedSecurityInfoW: bind(advapi32, 'GetNamedSecurityInfoW', 'uint32', [
      'str16', 'int', 'uint32', PPVOID, PPVOID, PPVOID, PPVOID, PPVOID,
    ]),
    getTempPathW: bind(kernel32, 'GetTempPathW', 'uint32', ['uint32', PVOID]),
    createFileW: bind(kernel32, 'CreateFileW', PVOID, ['str16', 'uint32', 'uint32', PVOID, 'uint32', 'uint32', PVOID]),
    lockFileEx: bind(kernel32, 'LockFileEx', 'int', [PVOID, 'uint32', 'uint32', 'uint32', 'uint32', PVOID]),
    unlockFileEx: bind(kernel32, 'UnlockFileEx', 'int', [PVOID, 'uint32', 'uint32', 'uint32', PVOID]),
    createPipe: bind(kernel32, 'CreatePipe', 'int', [PPVOID, PPVOID, PVOID, 'uint32']),
    setHandleInformation: bind(kernel32, 'SetHandleInformation', 'int', [PVOID, 'uint32', 'uint32']),
    createProcessAsUserW: bind(advapi32, 'CreateProcessAsUserW', 'int', [
      PVOID, 'str16', 'str16', PVOID, PVOID, 'int', 'uint32', PVOID, 'str16',
      lib.pointer(STARTUPINFOW), lib.pointer(PROCESS_INFORMATION),
    ]),
    readFile: bind(kernel32, 'ReadFile', 'int', [PVOID, PVOID, 'uint32', lib.pointer('uint32'), PVOID]),
    peekNamedPipe: bind(kernel32, 'PeekNamedPipe', 'int', [
      PVOID, PVOID, 'uint32', lib.pointer('uint32'), lib.pointer('uint32'), lib.pointer('uint32'),
    ]),
    waitForSingleObject: bind(kernel32, 'WaitForSingleObject', 'uint32', [PVOID, 'uint32']),
    getExitCodeProcess: bind(kernel32, 'GetExitCodeProcess', 'int', [PVOID, lib.pointer('uint32')]),
    createJobObjectW: bind(kernel32, 'CreateJobObjectW', PVOID, [PVOID, 'str16']),
    setInformationJobObject: bind(kernel32, 'SetInformationJobObject', 'int', [PVOID, 'int', PVOID, 'uint32']),
    assignProcessToJobObject: bind(kernel32, 'AssignProcessToJobObject', 'int', [PVOID, PVOID]),
    resumeThread: bind(kernel32, 'ResumeThread', 'uint32', [PVOID]),
    terminateProcess: bind(kernel32, 'TerminateProcess', 'int', [PVOID, 'uint32']),
    terminateJobObject: bind(kernel32, 'TerminateJobObject', 'int', [PVOID, 'uint32']),
  } as unknown as Win32Bindings
  return cachedBindings
}

/** 取得绑定表（首次调用时建立）。非 Windows 或缺少 koffi 时抛 AclUnavailableError。 */
export function loadWin32Bindings(): Win32Bindings {
  if (process.platform !== 'win32') {
    throw new AclUnavailableError('platform', `platform=${process.platform}`)
  }
  return bindingTable()
}

// ---- 指针 / 内存辅助 ----

export function isNullPtr(value: NativePtr | null | undefined): value is null | undefined {
  return value === null || value === undefined || (value as bigint) === 0n
}

export function isInvalidHandle(handle: NativePtr | null | undefined): boolean {
  if (isNullPtr(handle)) return true
  return (handle as bigint) === 0xFFFFFFFFFFFFFFFFn || (handle as bigint) === -1n
}

export function allocPtrSlot(): NativePtr {
  return koffi().alloc(ffiTypes().PVOID, 1) as NativePtr
}

export function allocUint32(): NativePtr {
  return koffi().alloc('uint32', 1) as NativePtr
}

export function allocBytes(length: number): NativePtr {
  return koffi().alloc('uint8', length) as NativePtr
}

export function allocOverlapped(): NativePtr {
  // Koffi 3.1.1 在 LockFileEx/UnlockFileEx 收到 NULL 时崩溃；同步句柄上用清零的 OVERLAPPED 等价。
  return allocBytes(32)
}

export function freeNative(pointer: NativePtr | undefined): void {
  if (pointer !== undefined) koffi().free(pointer)
}

export function encodeUint32(slot: NativePtr, value: number): void {
  koffi().encode(slot, 'uint32', value)
}

export function decodePtr(slot: NativePtr): NativePtr | null {
  const value = koffi().decode(slot, ffiTypes().PVOID) as NativePtr | null
  return isNullPtr(value) ? null : value
}

export function decodeUint32(slot: NativePtr): number {
  return koffi().decode(slot, 'uint32') as number
}

export function ptrAddress(pointer: NativePtr): bigint {
  return koffi().address(pointer)
}

export function decodePtrAt(buffer: Buffer, offset: number): NativePtr | null {
  const value = koffi().decode(buffer, offset, ffiTypes().PVOID) as NativePtr | null
  return isNullPtr(value) ? null : value
}

export function decodeUint8At(pointer: NativePtr, offset: number): number {
  return koffi().decode(pointer, offset, 'uint8') as number
}

export function decodeUint16At(pointer: NativePtr, offset: number): number {
  return koffi().decode(pointer, offset, 'uint16') as number
}

export function decodeUint32At(pointer: NativePtr, offset: number): number {
  return koffi().decode(pointer, offset, 'uint32') as number
}

/** 在内联 ACE 中按字段比较 SID，避免分配字符串。 */
export function sameSidAt(left: NativePtr, leftOffset: number, right: NativePtr, rightOffset: number): boolean {
  if (decodeUint8At(left, leftOffset) !== decodeUint8At(right, rightOffset)) return false
  const leftCount = decodeUint8At(left, leftOffset + 1)
  const rightCount = decodeUint8At(right, rightOffset + 1)
  if (leftCount !== rightCount || leftCount > abi.SID_MAX_SUB_AUTHORITIES) return false
  for (let index = 0; index < 6; index += 1) {
    if (decodeUint8At(left, leftOffset + 2 + index) !== decodeUint8At(right, rightOffset + 2 + index)) return false
  }
  for (let index = 0; index < leftCount; index += 1) {
    if (decodeUint32At(left, leftOffset + 8 + index * 4) !== decodeUint32At(right, rightOffset + 8 + index * 4)) return false
  }
  return true
}

// ---- STARTUPINFO / PROCESS_INFORMATION ----

export interface StartupInfoInput {
  cb: number
  dwFlags: number
  wShowWindow: number
  hStdInput: NativePtr
  hStdOutput: NativePtr
  hStdError: NativePtr
}

export interface ProcessInfoOutput {
  hProcess: NativePtr | null
  hThread: NativePtr | null
  dwProcessId: number
  dwThreadId: number
}

export function allocStartupInfo(): NativePtr {
  return koffi().alloc(ffiTypes().STARTUPINFOW, 1) as NativePtr
}

export function encodeStartupInfo(startupInfo: NativePtr, fields: StartupInfoInput): void {
  koffi().encode(startupInfo, ffiTypes().STARTUPINFOW, fields)
}

export function allocProcessInfo(): NativePtr {
  return koffi().alloc(ffiTypes().PROCESS_INFORMATION, 1) as NativePtr
}

export function decodeProcessInfo(processInfo: NativePtr): ProcessInfoOutput {
  return koffi().decode(processInfo, ffiTypes().PROCESS_INFORMATION) as ProcessInfoOutput
}

// ---- 错误 ----

export function errorText(api: Win32Bindings, win32Code: number): string {
  const buffer = Buffer.alloc(1024)
  const length = api.formatMessageW(
    abi.FORMAT_MESSAGE_FROM_SYSTEM | abi.FORMAT_MESSAGE_IGNORE_INSERTS,
    null,
    win32Code,
    0,
    buffer,
    buffer.length / 2,
    null,
  )
  return length === 0 ? '' : buffer.subarray(0, length * 2).toString('utf16le').trim()
}

export function throwLastError(api: Win32Bindings, name: string, detail?: string): never {
  const win32Code = api.getLastError()
  throw new Win32Error(name, win32Code, detail ?? errorText(api, win32Code))
}

export function throwWin32(api: Win32Bindings, name: string, win32Code: number, detail?: string): never {
  throw new Win32Error(name, win32Code, detail ?? errorText(api, win32Code))
}

export function getTempPath(api: Win32Bindings): string {
  const buffer = Buffer.alloc((abi.MAX_PATH + 1) * 2)
  const length = api.getTempPathW(buffer.length / 2, buffer)
  if (length === 0) throwLastError(api, 'GetTempPathW')
  if (length > buffer.length / 2) {
    throw new Win32Error('GetTempPathW', abi.ERROR_INSUFFICIENT_BUFFER, `需要 ${length} 字符，缓冲区只有 ${buffer.length / 2}`)
  }
  return buffer.subarray(0, length * 2).toString('utf16le')
}
