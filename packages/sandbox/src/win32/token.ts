/**
 * 受限令牌构造：打开当前进程令牌、提取 logon SID、创建能力 SID、`CreateRestrictedToken`。
 * 移植自 DSH `sandbox-windows-acl/src/token.ts`（MIT，DSH-003）；每次调用都检查返回值，
 * 任何失败都带 API 名与 Win32 码抛出——绝不静默用完整令牌启动子进程。
 */

import * as abi from './abi.js'
import {
  allocBytes,
  allocPtrSlot,
  allocUint32,
  decodePtr,
  freeNative,
  decodePtrAt,
  decodeUint32,
  encodeUint32,
  isNullPtr,
  ptrAddress,
  throwLastError,
  throwWin32,
  type NativePtr,
  type Win32Bindings,
} from './ffi.js'

export function openCurrentProcessToken(api: Win32Bindings): NativePtr {
  const processHandle = api.openProcess(abi.PROCESS_QUERY_INFORMATION, 0, process.pid)
  if (isNullPtr(processHandle)) throwLastError(api, 'OpenProcess', `pid ${process.pid}`)

  const tokenSlot = allocPtrSlot()
  const opened = api.openProcessToken(
    processHandle,
    abi.TOKEN_QUERY | abi.TOKEN_DUPLICATE | abi.TOKEN_ADJUST_DEFAULT | abi.TOKEN_ASSIGN_PRIMARY,
    tokenSlot,
  )
  if (opened === 0) {
    const win32Code = api.getLastError()
    api.closeHandle(processHandle)
    throwWin32(api, 'OpenProcessToken', win32Code, `pid ${process.pid}`)
  }
  if (api.closeHandle(processHandle) === 0) throwLastError(api, 'CloseHandle', 'OpenProcess 句柄')
  const token = decodePtr(tokenSlot)
  if (token === null) throwWin32(api, 'OpenProcessToken', api.getLastError(), '令牌句柄为空')
  return token
}

/** 找到令牌的 logon SID（S-1-5-5-x-y，SE_GROUP_LOGON_ID）：WinSta0 等按登录会话保护的对象需要它。 */
export function findLogonSid(api: Win32Bindings, token: NativePtr): NativePtr {
  const neededSlot = allocUint32()
  let needed: number
  try {
    api.getTokenInformation(token, abi.TokenGroups, null, 0, neededSlot) // 预期 ERROR_INSUFFICIENT_BUFFER
    needed = decodeUint32(neededSlot)
  } finally {
    freeNative(neededSlot)
  }
  if (needed === 0) throwLastError(api, 'GetTokenInformation', 'TokenGroups 长度查询')
  if (needed < abi.TOKEN_GROUPS_OFFSET) throwWin32(api, 'GetTokenInformation', api.getLastError(), `TokenGroups 长度异常 ${needed}`)

  const groups = Buffer.alloc(needed)
  const sizeSlot = allocUint32()
  const readGroups = (): number => {
    try {
      return api.getTokenInformation(token, abi.TokenGroups, groups, groups.length, sizeSlot)
    } finally {
      freeNative(sizeSlot)
    }
  }
  if (readGroups() === 0) {
    throwLastError(api, 'GetTokenInformation', 'TokenGroups')
  }
  const groupCount = groups.readUInt32LE(0)
  for (let index = 0; index < groupCount; index++) {
    const sidPtr = decodePtrAt(groups, abi.TOKEN_GROUPS_OFFSET + index * abi.SID_AND_ATTRIBUTES_SIZE)
    const attributes = groups.readUInt32LE(abi.TOKEN_GROUPS_OFFSET + index * abi.SID_AND_ATTRIBUTES_SIZE + 8)
    // >>> 0：JS 位运算是有符号 32 位，SE_GROUP_LOGON_ID 最高位为 1。
    const isLogonId = ((attributes & abi.SE_GROUP_LOGON_ID) >>> 0) === (abi.SE_GROUP_LOGON_ID >>> 0)
    if (sidPtr === null || !isLogonId) continue
    const sidLength = api.getLengthSid(sidPtr)
    if (sidLength === 0) throwLastError(api, 'GetLengthSid', `logon SID group ${index}`)
    const copy = allocBytes(sidLength)
    if (api.copySid(sidLength, copy, sidPtr) === 0) throwLastError(api, 'CopySid', `logon SID group ${index}`)
    return copy
  }
  throw new Error(`受限令牌前置条件失败：${groupCount} 个令牌组中找不到 logon SID`)
}

/** 创建一个众所周知的 SID（68 字节缓冲）并校验。 */
export function makeWellKnownSid(api: Win32Bindings, type: number): NativePtr {
  const sid = allocBytes(abi.SECURITY_MAX_SID_SIZE)
  const sizeSlot = allocUint32()
  try {
    encodeUint32(sizeSlot, abi.SECURITY_MAX_SID_SIZE)
    if (api.createWellKnownSid(type, null, sid, sizeSlot) === 0) {
      throwLastError(api, 'CreateWellKnownSid', `type ${type}`)
    }
  } finally {
    freeNative(sizeSlot)
  }
  if (api.isValidSid(sid) === 0) throwLastError(api, 'IsValidSid', `CreateWellKnownSid type ${type}`)
  return sid
}

/**
 * 在令牌的默认 DACL 中补一条 restricting SID 的完全访问 ACE。
 * 受限子进程新建对象（匿名管道、同步对象）时沿用该默认 DACL；若其中没有 restricting SID，
 * WRITE_RESTRICTED 的 pass-2 检查会拒绝建对象，导致孙进程 spawn 失败（EPERM）。
 */
export function setTokenDefaultDaclGrant(api: Win32Bindings, token: NativePtr, sidPtr: NativePtr): void {
  const neededSlot = allocUint32()
  let needed: number
  try {
    api.getTokenInformation(token, abi.TokenDefaultDacl, null, 0, neededSlot)
    needed = decodeUint32(neededSlot)
  } finally {
    freeNative(neededSlot)
  }
  if (needed === 0) throwLastError(api, 'GetTokenInformation', 'TokenDefaultDacl 长度查询')
  const buffer = Buffer.alloc(needed)
  const sizeSlot = allocUint32()
  const readDacl = (): number => {
    try {
      return api.getTokenInformation(token, abi.TokenDefaultDacl, buffer, buffer.length, sizeSlot)
    } finally {
      freeNative(sizeSlot)
    }
  }
  if (readDacl() === 0) {
    throwLastError(api, 'GetTokenInformation', 'TokenDefaultDacl')
  }
  const currentDacl = decodePtrAt(buffer, 0)
  if (currentDacl === null) throw new Error('setTokenDefaultDaclGrant：令牌没有可扩展的默认 DACL')

  const entry = Buffer.alloc(abi.EXPLICIT_ACCESS_W_SIZE)
  entry.writeUInt32LE(abi.FILE_ALL_ACCESS, 0)
  entry.writeUInt32LE(abi.GRANT_ACCESS, 4)
  entry.writeUInt32LE(abi.SUB_CONTAINERS_AND_OBJECTS_INHERIT, 8)
  entry.writeUInt32LE(abi.NO_MULTIPLE_TRUSTEE, 24)
  entry.writeUInt32LE(abi.TRUSTEE_IS_SID, 28)
  entry.writeUInt32LE(abi.TRUSTEE_IS_UNKNOWN, 32)
  entry.writeBigUInt64LE(ptrAddress(sidPtr), 40)

  const newDaclSlot = allocPtrSlot()
  const result = api.setEntriesInAclW(1, entry, currentDacl, newDaclSlot)
  if (result !== abi.ERROR_SUCCESS) throwWin32(api, 'SetEntriesInAclW', result, '默认 DACL 合并')
  const newDacl = decodePtr(newDaclSlot)
  if (newDacl === null) throwWin32(api, 'SetEntriesInAclW', result, '默认 DACL 合并结果为空')

  const info = Buffer.alloc(8)
  info.writeBigUInt64LE(newDacl, 0)
  if (api.setTokenInformation(token, abi.TokenDefaultDacl, info, info.length) === 0) {
    const win32Code = api.getLastError()
    api.localFree(newDacl)
    throwWin32(api, 'SetTokenInformation', win32Code, 'TokenDefaultDacl')
  }
  api.localFree(newDacl)
}

/** 把受限令牌降到 Low 完整性（S-1-16-4096）。缺少所有权/特权时抛 Win32 5。 */
export function restrictTokenIntegrity(api: Win32Bindings, token: NativePtr, lowLabelSidPtr: NativePtr): void {
  const sidLength = api.getLengthSid(lowLabelSidPtr)
  if (sidLength === 0) throwLastError(api, 'GetLengthSid', 'Low 完整性 SID')
  const info = Buffer.alloc(abi.TOKEN_MANDATORY_LABEL_SIZE + sidLength)
  info.writeBigUInt64LE(ptrAddress(lowLabelSidPtr), 0)
  info.writeUInt32LE(abi.SE_GROUP_INTEGRITY, 8)
  if (api.setTokenInformation(token, abi.TokenIntegrityLevel, info, info.length) === 0) {
    throwLastError(api, 'SetTokenInformation', 'TokenIntegrityLevel (Low)')
  }
}

function buildRestrictingSids(sids: readonly NativePtr[]): Buffer {
  const buffer = Buffer.alloc(abi.SID_AND_ATTRIBUTES_SIZE * sids.length)
  sids.forEach((sid, index) => {
    buffer.writeBigUInt64LE(ptrAddress(sid), abi.SID_AND_ATTRIBUTES_SIZE * index)
  })
  return buffer
}

export interface RestrictingSidSet {
  world: NativePtr
}

/**
 * 创建写受限令牌：
 *  - read-only：restricting = [logon SID, Everyone]
 *  - workspace-write：restricting = [logon SID, Everyone, ...能力 SID]
 *
 * logon SID + Everyone 是保活组：缺少它们时 DLL 初始化失败（0xC0000142），CNG/pwsh 也会崩。
 * Authenticated Users / INTERACTIVE / LOCAL 故意不在列表内：关闭 C:\ 根建目录与 Public 树写入这两条环境逃逸。
 */
export function createRestrictedToken(
  api: Win32Bindings,
  currentToken: NativePtr,
  logonSid: NativePtr,
  writeSids: readonly NativePtr[],
  known: RestrictingSidSet,
  mode: 'read-only' | 'workspace-write',
): NativePtr {
  if (mode === 'workspace-write' && writeSids.length === 0) {
    throw new Error('createRestrictedToken：workspace-write 至少需要一个能力 SID')
  }
  const restricting = mode === 'read-only' ? [logonSid, known.world] : [logonSid, known.world, ...writeSids]
  const restrictingSids = buildRestrictingSids(restricting)
  const tokenSlot = allocPtrSlot()
  const created = api.createRestrictedToken(
    currentToken,
    abi.DISABLE_MAX_PRIVILEGE | abi.WRITE_RESTRICTED,
    0,
    null,
    0,
    null,
    restricting.length,
    restrictingSids,
    tokenSlot,
  )
  if (created === 0) throwLastError(api, 'CreateRestrictedToken', `restricting SID 数量 ${restricting.length}`)
  const token = decodePtr(tokenSlot)
  if (token === null) throwWin32(api, 'CreateRestrictedToken', api.getLastError(), '令牌句柄为空')
  return token
}
