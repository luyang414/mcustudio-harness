import { existsSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import type { CodingView } from '@agent-desktop/desktop-protocol'
import { sessionFileFor } from '@agent-desktop/desktop-host/session-catalog'
import { assertStateRootPath, isPathInside } from '@agent-desktop/agent-host/path-safety'

function sessionLogWithin(stateRoot: string, sessionId: string): string {
  assertStateRootPath(stateRoot)
  const file = sessionFileFor(join(stateRoot, 'agent'), sessionId)
  if (existsSync(stateRoot)) {
    try {
      if (!isPathInside(stateRoot, file)) throw new Error(`session log escapes state root: ${file}`)
    } catch (error) {
      throw new Error(`session log boundary cannot be verified: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return file
}

const MAX_SESSION_LOG_BYTES = 32 * 1024 * 1024

/** Export only the selected Session log and its public view, never config/auth files. */
export async function readSessionExport(coding: CodingView, stateRoot: string): Promise<{ markdown: string; zip: Uint8Array }> {
  let log = new Uint8Array()
  try {
    const file = await open(sessionLogWithin(stateRoot, coding.sessionId), 'r')
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size > MAX_SESSION_LOG_BYTES) throw new Error('会话日志超过 32 MiB 导出上限。')
      const bytes = Buffer.alloc(info.size)
      let offset = 0
      while (offset < bytes.length) {
        const read = await file.read(bytes, offset, bytes.length - offset, offset)
        if (read.bytesRead === 0) break
        offset += read.bytesRead
      }
      log = bytes.subarray(0, offset)
    } finally { await file.close() }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const title = coding.sessions?.find(row => row.id === coding.sessionId)?.name ?? '当前会话'
  const sections = coding.messages.map(message => {
    const blocks = message.blocks.map(block => {
      switch (block.type) {
        case 'text': return block.text
        case 'thinking': return `<details><summary>Thinking</summary>\n\n${block.text}\n\n</details>`
        case 'tool-call': return `### ${block.name} (${block.status})\n\n~~~json\n${block.args}\n~~~\n\n${block.result ?? ''}`
        case 'file-attachment':
        case 'image-attachment': return `[附件：${block.attachment.name ?? block.type}]`
        case 'attachment': return '[附件]'
      }
    })
    return `## ${message.role === 'user' ? 'User' : 'Assistant'}\n\n${blocks.join('\n\n')}`
  })
  const markdown = `# ${title}\n\n${sections.length === 0 ? '暂无消息' : sections.join('\n\n')}\n`
  const model = coding.model === undefined ? undefined : {
    providerId: coding.model.providerId,
    modelId: coding.model.modelId,
    ...(coding.model.api === undefined ? {} : { api: coding.model.api }),
    ...(coding.model.displayName === undefined ? {} : { displayName: coding.model.displayName }),
    configured: coding.model.configured,
    ...(coding.model.reasoningEffort === undefined ? {} : { reasoningEffort: coding.model.reasoningEffort }),
    ...(coding.model.reasoningEfforts === undefined ? {} : { reasoningEfforts: coding.model.reasoningEfforts }),
  }
  const selected = {
    workspaceId: coding.workspaceId,
    sessionId: coding.sessionId,
    permissionMode: coding.permissionMode,
    ...(coding.permissionSource === undefined ? {} : { permissionSource: coding.permissionSource }),
    ...(model === undefined ? {} : { model }),
    ...(coding.sessions === undefined ? {} : { sessions: coding.sessions.filter(row => row.id === coding.sessionId) }),
  }
  const zip = zipSync({
    'session.jsonl': log,
    'conversation.md': strToU8(markdown),
    'session.json': strToU8(JSON.stringify(selected, null, 2)),
  }, { level: 6 })
  return { markdown, zip }
}
