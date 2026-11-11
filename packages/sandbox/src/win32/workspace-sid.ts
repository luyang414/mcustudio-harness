/**
 * 能力 SID 派生。移植自 DSH `sandbox-windows-acl/src/workspace-sid.ts`（MIT，DSH-003）。
 *
 * 工作区 SID 由规范化路径确定性派生（S-1-4-x-y）：同一工作区跨会话/重启使用同一 SID，
 * 工作区根的 ACE 只物化一次，后续命中精确 ACE 跳过。临时目录用独立的三段 SID 域隔离，
 * 避免同一工作区的兄弟会话互相写对方临时目录。
 */

import { createHash } from 'node:crypto'

function capabilitySid(input: string, domain = ''): string {
  const digest = createHash('sha256').update(domain, 'utf8').update(input, 'utf8').digest()
  const first = (digest.readUInt32LE(0) % (2 ** 30 - 1)) + 1
  const second = (digest.readUInt32LE(4) % (2 ** 30 - 1)) + 1
  return domain === '' ? `S-1-4-${first}-${second}` : `S-1-4-${first}-${second}-1`
}

/** 工作区写权限 SID。入参必须是 `realpathSync.native` 规范化后的绝对路径。 */
export function workspaceWriteSid(workspaceRoot: string): string {
  return capabilitySid(workspaceRoot)
}

/** 私有临时目录的写权限 SID。 */
export function tempWriteSid(tempDir: string): string {
  return capabilitySid(tempDir, 'temp\0')
}
