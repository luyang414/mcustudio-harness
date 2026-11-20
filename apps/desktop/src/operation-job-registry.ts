import { createRequire } from 'node:module'
import type Koffi from 'koffi'

type KoffiApi = typeof Koffi
type NativePtr = ReturnType<KoffiApi['pointer']>

export interface OperationJobControl {
  duplicateFromHost?(hostPid: number, sourceHandle: bigint): bigint
  activeProcessCount(handle: bigint): number
  terminate(handle: bigint, exitCode: number): void
  close(handle: bigint): void
}

const MAX_HANDLE = 0xffff_ffff_ffff_ffffn

function parseHandle(value: string): bigint {
  if (!/^[0-9]{1,20}$/u.test(value)) throw new Error('invalid Job handle')
  const handle = BigInt(value)
  if (handle <= 0n || handle > MAX_HANDLE) throw new Error('invalid Job handle')
  return handle
}

export class OperationJobRegistry {
  private readonly handles = new Map<string, bigint>()

  constructor(private readonly control: OperationJobControl) {}

  adopt(operationId: string, handleValue: string): void {
    if (operationId.trim() === '' || operationId.length > 128) throw new Error('invalid operation id')
    const handle = parseHandle(handleValue)
    const current = this.handles.get(operationId)
    if (current !== undefined) {
      if (current === handle) return
      throw new Error(`operation ${operationId} already has a Job handle`)
    }
    this.handles.set(operationId, handle)
  }

  adoptFromHost(operationId: string, hostPid: number, sourceValue: string): void {
    if (operationId.trim() === '' || operationId.length > 128 || this.handles.has(operationId)) throw new Error('invalid or duplicate build Job operation id')
    if (!Number.isSafeInteger(hostPid) || hostPid < 1 || this.control.duplicateFromHost === undefined) throw new Error('operation Host process is unavailable')
    const duplicate = this.control.duplicateFromHost(hostPid, parseHandle(sourceValue))
    try {
      if (this.control.activeProcessCount(duplicate) !== 1) throw new Error('expected one suspended process in build Job')
      this.handles.set(operationId, duplicate)
    } catch (error) {
      this.control.close(duplicate)
      throw error
    }
  }

  has(operationId: string): boolean {
    return this.handles.has(operationId)
  }

  activeProcesses(operationId: string): number | undefined {
    const handle = this.handles.get(operationId)
    return handle === undefined ? undefined : this.control.activeProcessCount(handle)
  }

  terminate(operationId: string, exitCode = 1): number | undefined {
    const handle = this.handles.get(operationId)
    if (handle === undefined) return undefined
    this.control.terminate(handle, exitCode)
    return this.control.activeProcessCount(handle)
  }

  release(operationId: string): boolean {
    const handle = this.handles.get(operationId)
    if (handle === undefined) return true
    if (this.control.activeProcessCount(handle) !== 0) return false
    this.control.close(handle)
    this.handles.delete(operationId)
    return true
  }

  listOperationIds(): string[] {
    return [...this.handles.keys()]
  }
}

export function createWindowsOperationJobControl(): OperationJobControl {
  if (process.platform !== 'win32') throw new Error('Windows Job control is unavailable on this platform')
  const require = createRequire(import.meta.url)
  const koffi = require('koffi') as KoffiApi
  const kernel = koffi.load('kernel32.dll')
  const PVOID = koffi.pointer('void')
  const bind = (name: string, result: NativePtr | string, args: Array<NativePtr | string>): unknown => kernel.func('__stdcall', name, result, args)
  const query = bind('QueryInformationJobObject', 'int', [PVOID, 'int', PVOID, 'uint32', PVOID]) as (handle: bigint, kind: number, information: Buffer, length: number, returned: NativePtr | null) => number
  const terminate = bind('TerminateJobObject', 'int', [PVOID, 'uint32']) as (handle: bigint, code: number) => number
  const close = bind('CloseHandle', 'int', [PVOID]) as (handle: bigint) => number
  const getLastError = bind('GetLastError', 'uint32', []) as () => number
  const openProcess = bind('OpenProcess', PVOID, ['uint32', 'int', 'uint32']) as (access: number, inherit: number, pid: number) => bigint | null
  const duplicateHandle = bind('DuplicateHandle', 'int', [PVOID, PVOID, PVOID, koffi.pointer(PVOID), 'uint32', 'int', 'uint32']) as
    (source: bigint, handle: bigint, target: bigint, result: Buffer, access: number, inherit: number, options: number) => number
  return {
    duplicateFromHost(hostPid, sourceHandle) {
      const host = openProcess(0x0040, 0, hostPid) // PROCESS_DUP_HANDLE
      if (host === null || host === 0n) throw new Error(`OpenProcess failed (win32=${getLastError()})`)
      try {
        const slot = Buffer.alloc(8)
        // JOB_OBJECT_QUERY | JOB_OBJECT_TERMINATE. Only the duplicated handle is used in main.
        if (duplicateHandle(host, sourceHandle, -1n, slot, 0x000c, 0, 0) === 0) {
          throw new Error(`DuplicateHandle(Job) failed (win32=${getLastError()})`)
        }
        return slot.readBigUInt64LE()
      } finally {
        close(host)
      }
    },
    activeProcessCount(handle) {
      const information = Buffer.alloc(48)
      if (query(handle, 1, information, information.length, null) === 0) throw new Error(`QueryInformationJobObject failed (win32=${getLastError()})`)
      return information.readUInt32LE(40)
    },
    terminate(handle, exitCode) {
      if (terminate(handle, exitCode) === 0) throw new Error(`TerminateJobObject failed (win32=${getLastError()})`)
    },
    close(handle) {
      if (close(handle) === 0) throw new Error(`CloseHandle(Job) failed (win32=${getLastError()})`)
    },
  }
}
