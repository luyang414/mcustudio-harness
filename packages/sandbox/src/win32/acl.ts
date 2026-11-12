/**
 * 目录 DACL 与完整性标签编辑：给能力 SID 授予写权限、给 Everyone 加删除子项 Deny、
 * 可选地打 Low 强制完整性标签。移植自 DSH `sandbox-windows-acl/src/acl.ts`（MIT，DSH-005）。
 *
 * 与 DSH 的差异（显式登记）：`integrity: 'none'` 时跳过 Low 标签，只保留
 * DACL + 受限令牌两层——用于当前账户无法设置强制完整性标签（目录非本人所有、缺
 * WRITE_OWNER/SeRelabelPrivilege）的环境。该模式由调用方在状态中标注 `acl-partial`，
 * 不静默降级。grant 的读-改-写在同一路径的排他锁内完成，避免并发实例互相覆盖 ACE。
 */

import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import * as abi from './abi.js'
import {
  allocOverlapped,
  allocPtrSlot,
  decodePtr,
  decodeUint16At,
  decodeUint32At,
  decodeUint8At,
  freeNative,
  getTempPath,
  isInvalidHandle,
  isNullPtr,
  ptrAddress,
  sameSidAt,
  throwLastError,
  throwWin32,
  type NativePtr,
  type Win32Bindings,
} from './ffi.js'

export type IntegrityLevel = 'low' | 'none'

export function buildExplicitAccess(
  sidPtr: NativePtr,
  mode: number,
  permissions: number,
  inheritance: number = abi.SUB_CONTAINERS_AND_OBJECTS_INHERIT,
): Buffer {
  const entry = Buffer.alloc(abi.EXPLICIT_ACCESS_W_SIZE)
  entry.writeUInt32LE(permissions, 0)
  entry.writeUInt32LE(mode, 4)
  entry.writeUInt32LE(inheritance, 8)
  entry.writeUInt32LE(abi.NO_MULTIPLE_TRUSTEE, 24)
  entry.writeUInt32LE(abi.TRUSTEE_IS_SID, 28)
  entry.writeUInt32LE(abi.TRUSTEE_IS_UNKNOWN, 32)
  entry.writeBigUInt64LE(ptrAddress(sidPtr), 40)
  return entry
}

function lockFilePath(api: Win32Bindings, path: string): string {
  const digest = createHash('sha256').update(path.toLowerCase()).digest('hex').slice(0, 16)
  return join(getTempPath(api), 'mcustudio-acl-locks', `${digest}.lock`)
}

function withPathLock<T>(api: Win32Bindings, path: string, action: () => T): T {
  const lockPath = lockFilePath(api, path)
  mkdirSync(dirname(lockPath), { recursive: true })
  const handle = api.createFileW(
    lockPath,
    abi.GENERIC_READ | abi.GENERIC_WRITE,
    abi.FILE_SHARE_READ | abi.FILE_SHARE_WRITE,
    null,
    abi.OPEN_ALWAYS,
    0,
    null,
  )
  if (isInvalidHandle(handle)) throwLastError(api, 'CreateFileW', lockPath)
  const overlapped = allocOverlapped()
  try {
    if (api.lockFileEx(handle, abi.LOCKFILE_EXCLUSIVE_LOCK, 0, 1, 0, overlapped) === 0) {
      const win32Code = api.getLastError()
      api.closeHandle(handle)
      throwWin32(api, 'LockFileEx', win32Code, lockPath)
    }
    let result: T
    try {
      result = action()
    } catch (error) {
      api.unlockFileEx(handle, 0, 1, 0, overlapped)
      api.closeHandle(handle)
      throw error
    }
    if (api.unlockFileEx(handle, 0, 1, 0, overlapped) === 0) {
      const win32Code = api.getLastError()
      api.closeHandle(handle)
      throwWin32(api, 'UnlockFileEx', win32Code, lockPath)
    }
    if (api.closeHandle(handle) === 0) throwLastError(api, 'CloseHandle', `锁文件 ${lockPath}`)
    return result
  } finally {
    freeNative(overlapped)
  }
}

interface CurrentSecurity {
  oldAcl: NativePtr | null
  labelAcl: NativePtr | null
  descriptor: NativePtr | null
}

/**
 * 读取目录当前显式 DACL 与强制标签。返回的 ACL 指针位于安全描述符分配块内：
 * 只能 LocalFree 描述符，且必须在 SetEntriesInAclW 消费完 ACL 之后再释放。
 */
function readCurrentSecurity(api: Win32Bindings, path: string): CurrentSecurity {
  const ownerSlot = allocPtrSlot()
  const groupSlot = allocPtrSlot()
  const daclSlot = allocPtrSlot()
  const saclSlot = allocPtrSlot()
  const descriptorSlot = allocPtrSlot()
  const readResult = api.getNamedSecurityInfoW(
    path,
    abi.SE_FILE_OBJECT,
    abi.DACL_SECURITY_INFORMATION | abi.LABEL_SECURITY_INFORMATION,
    ownerSlot,
    groupSlot,
    daclSlot,
    saclSlot,
    descriptorSlot,
  )
  if (readResult !== abi.ERROR_SUCCESS) throwWin32(api, 'GetNamedSecurityInfoW', readResult, path)
  return { oldAcl: decodePtr(daclSlot), labelAcl: decodePtr(saclSlot), descriptor: decodePtr(descriptorSlot) }
}

function buildLowLabelAcl(api: Win32Bindings, lowLabelSidPtr: NativePtr): NativePtr {
  const sidLength = api.getLengthSid(lowLabelSidPtr)
  if (sidLength === 0) throwLastError(api, 'GetLengthSid', 'Low 完整性 SID')
  const aclLength = abi.ACL_HEADER_SIZE + abi.MANDATORY_ACE_OVERHEAD + sidLength
  const acl = api.localAlloc(abi.LPTR, aclLength)
  if (isNullPtr(acl)) throwLastError(api, 'LocalAlloc', 'Low 完整性 ACL')
  if (api.initializeAcl(acl, aclLength, abi.ACL_REVISION) === 0) {
    const win32Code = api.getLastError()
    api.localFree(acl)
    throwWin32(api, 'InitializeAcl', win32Code, 'Low 完整性 ACL')
  }
  if (api.addMandatoryAce(
    acl,
    abi.ACL_REVISION,
    abi.SUB_CONTAINERS_AND_OBJECTS_INHERIT,
    abi.SYSTEM_MANDATORY_LABEL_NO_WRITE_UP,
    lowLabelSidPtr,
  ) === 0) {
    const win32Code = api.getLastError()
    api.localFree(acl)
    throwWin32(api, 'AddMandatoryAce', win32Code, 'Low 完整性 ACL')
  }
  return acl
}

function hasExactEntry(acl: NativePtr, aceType: number, inheritance: number, mask: number, sidPtr: NativePtr): boolean {
  const aclSize = decodeUint16At(acl, 2)
  const aceCount = decodeUint16At(acl, 4)
  if (aclSize < 8 || aclSize > 1_048_576) return false
  let offset = 8
  for (let index = 0; index < aceCount; index++) {
    const aceSize = decodeUint16At(acl, offset + 2)
    if (aceSize < 8 || offset + aceSize > aclSize) return false
    const exact = decodeUint8At(acl, offset) === aceType
      && decodeUint8At(acl, offset + 1) === inheritance
      && decodeUint32At(acl, offset + 4) === mask
    if (exact && sameSidAt(acl, offset + 8, sidPtr, 0)) return true
    offset += aceSize
  }
  return false
}

function hasExactGrant(oldAcl: NativePtr, sidPtr: NativePtr): boolean {
  return hasExactEntry(oldAcl, abi.ACCESS_ALLOWED_ACE_TYPE, abi.SUB_CONTAINERS_AND_OBJECTS_INHERIT, abi.GRANT_MASK, sidPtr)
}

function hasExactDeny(oldAcl: NativePtr, worldSidPtr: NativePtr): boolean {
  return hasExactEntry(oldAcl, abi.ACCESS_DENIED_ACE_TYPE, abi.CONTAINER_INHERIT_ACE, abi.FILE_DELETE_CHILD, worldSidPtr)
}

function hasExactLabel(labelAcl: NativePtr, lowLabelSidPtr: NativePtr): boolean {
  return hasExactEntry(
    labelAcl,
    abi.SYSTEM_MANDATORY_LABEL_ACE_TYPE,
    abi.SUB_CONTAINERS_AND_OBJECTS_INHERIT,
    abi.SYSTEM_MANDATORY_LABEL_NO_WRITE_UP,
    lowLabelSidPtr,
  )
}

function hasForeignGrant(oldAcl: NativePtr, sidPtr: NativePtr): boolean {
  const aclSize = decodeUint16At(oldAcl, 2)
  const aceCount = decodeUint16At(oldAcl, 4)
  if (aclSize < 8 || aclSize > 1_048_576) return false
  let offset = 8
  for (let index = 0; index < aceCount; index++) {
    const aceSize = decodeUint16At(oldAcl, offset + 2)
    if (aceSize < 8 || offset + aceSize > aclSize) return false
    const isGrant = decodeUint8At(oldAcl, offset) === abi.ACCESS_ALLOWED_ACE_TYPE
      && decodeUint32At(oldAcl, offset + 4) === abi.GRANT_MASK
    if (isGrant && !sameSidAt(oldAcl, offset + 8, sidPtr, 0)) return true
    offset += aceSize
  }
  return false
}

/** 强制标签编辑：设置、清除或保持不变。 */
type LabelEdit = { kind: 'apply'; acl: NativePtr } | { kind: 'clear' } | { kind: 'keep' }

function mergeAndApply(
  api: Win32Bindings,
  path: string,
  entries: Buffer,
  oldAcl: NativePtr | null,
  labelEdit: LabelEdit,
  descriptor: NativePtr | null,
  label: string,
): void {
  const newAclSlot = allocPtrSlot()
  let newAcl: NativePtr | null
  try {
    const mergeResult = api.setEntriesInAclW(entries.length / abi.EXPLICIT_ACCESS_W_SIZE, entries, oldAcl, newAclSlot)
    if (mergeResult !== abi.ERROR_SUCCESS) {
      if (descriptor !== null) api.localFree(descriptor)
      if (labelEdit.kind === 'apply') api.localFree(labelEdit.acl)
      throwWin32(api, 'SetEntriesInAclW', mergeResult, `${label}(${path})`)
    }
    newAcl = decodePtr(newAclSlot)
  } finally {
    freeNative(newAclSlot)
  }
  if (newAcl === null) {
    if (descriptor !== null) api.localFree(descriptor)
    if (labelEdit.kind === 'apply') api.localFree(labelEdit.acl)
    throwWin32(api, 'SetEntriesInAclW', api.getLastError(), `${label}(${path}): 合并结果为空`)
  }

  const freedDescriptor = descriptor !== null ? api.localFree(descriptor) : null
  const information = labelEdit.kind === 'keep'
    ? abi.DACL_SECURITY_INFORMATION
    : abi.DACL_SECURITY_INFORMATION | abi.LABEL_SECURITY_INFORMATION
  const applyResult = api.setNamedSecurityInfoW(
    path,
    abi.SE_FILE_OBJECT,
    information,
    null,
    null,
    newAcl,
    labelEdit.kind === 'apply' ? labelEdit.acl : null,
  )
  const freedNew = api.localFree(newAcl)
  const freedLabel = labelEdit.kind === 'apply' ? api.localFree(labelEdit.acl) : null
  if (applyResult !== abi.ERROR_SUCCESS) throwWin32(api, 'SetNamedSecurityInfoW', applyResult, `${label}(${path})`)
  if (freedDescriptor !== null && !isNullPtr(freedDescriptor)) throwLastError(api, 'LocalFree', `${label}(${path}) descriptor`)
  if (!isNullPtr(freedNew)) throwLastError(api, 'LocalFree', `${label}(${path}) new ACL`)
  if (freedLabel !== null && !isNullPtr(freedLabel)) throwLastError(api, 'LocalFree', `${label}(${path}) label ACL`)
}

export interface GrantWriteOptions {
  integrity: IntegrityLevel
  /** Low 完整性 SID；integrity='none' 时忽略。 */
  lowLabelSid?: NativePtr
}

/**
 * 给能力 SID 授予 `GRANT_MASK`、给 Everyone 加 FILE_DELETE_CHILD 的容器继承 Deny，
 * 并在 integrity='low' 时打 Low 标签——一次 SetNamedSecurityInfoW 完成。
 *
 * 幂等：精确 ACE + Deny（+ 标签）已存在时跳过 apply，避免整棵树重新传播。
 * 失败即抛：不会留下“半授予”的目录。
 */
export function grantWrite(
  api: Win32Bindings,
  path: string,
  sidPtr: NativePtr,
  worldSidPtr: NativePtr,
  options: GrantWriteOptions,
): void {
  withPathLock(api, path, () => {
    const { oldAcl, labelAcl, descriptor } = readCurrentSecurity(api, path)
    const labelReady = options.integrity === 'none'
      || (labelAcl !== null && hasExactLabel(labelAcl, options.lowLabelSid as NativePtr))
    if (oldAcl !== null && labelReady && hasExactGrant(oldAcl, sidPtr) && hasExactDeny(oldAcl, worldSidPtr)) {
      if (descriptor !== null) {
        const freed = api.localFree(descriptor)
        if (!isNullPtr(freed)) throwLastError(api, 'LocalFree', `grantWrite(${path}) descriptor`)
      }
      return
    }

    let labelEdit: LabelEdit = { kind: 'keep' }
    if (options.integrity === 'low') {
      if (options.lowLabelSid === undefined) throw new Error('grantWrite：integrity=low 需要 Low 完整性 SID')
      try {
        labelEdit = { kind: 'apply', acl: buildLowLabelAcl(api, options.lowLabelSid) }
      } catch (error) {
        if (descriptor !== null) api.localFree(descriptor)
        throw error
      }
    }

    mergeAndApply(
      api,
      path,
      Buffer.concat([
        buildExplicitAccess(worldSidPtr, abi.DENY_ACCESS, abi.FILE_DELETE_CHILD, abi.CONTAINER_INHERIT_ACE),
        buildExplicitAccess(sidPtr, abi.GRANT_ACCESS, abi.GRANT_MASK),
      ]),
      oldAcl,
      labelEdit,
      descriptor,
      'grantWrite',
    )
  })
}

/** 移除能力 SID 的全部 ACE；无其他能力授予时清除共享 Low 标签。 */
export function revokeWrite(api: Win32Bindings, path: string, sidPtr: NativePtr): boolean {
  return withPathLock(api, path, () => {
    const { oldAcl, descriptor } = readCurrentSecurity(api, path)
    if (oldAcl === null) {
      if (descriptor !== null) {
        const freed = api.localFree(descriptor)
        if (!isNullPtr(freed)) throwLastError(api, 'LocalFree', `revokeWrite(${path}) descriptor`)
      }
      return false
    }
    mergeAndApply(
      api,
      path,
      buildExplicitAccess(sidPtr, abi.REVOKE_ACCESS, 0),
      oldAcl,
      hasForeignGrant(oldAcl, sidPtr) ? { kind: 'keep' } : { kind: 'clear' },
      descriptor,
      'revokeWrite',
    )
    return true
  })
}
