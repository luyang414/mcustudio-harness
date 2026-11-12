import { SessionManager } from '@earendil-works/pi-coding-agent'

/** Read Pi's summaries without opening an Agent session or modifying its log. */
export async function listHostSessionSummaries(sessionDir: string) {
  // This directory is already scoped by the Host index. Legacy logs recorded
  // the launcher's cwd, so filtering their headers by workspace would drop them.
  const summaries = await SessionManager.listAll(sessionDir)
  return summaries.map(info => ({
    file: info.path,
    createdAt: info.created.getTime(),
    updatedAt: info.modified.getTime(),
    blank: info.messageCount === 0,
  }))
}
