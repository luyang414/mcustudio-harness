import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'

export type JournalPhase = 'intent' | 'committed' | 'aborted'

export interface JournalEntry {
  proposalId: string
  phase: JournalPhase
  at: string
  reason?: string
}

const SESSION = /^(?!\.{1,2}$)[A-Za-z0-9._-]+$/

/**
 * 执行补偿日志：intent 先于副作用落盘，committed/aborted 收尾。
 * 崩溃后 pending 项表示“可能已执行但未记账”，禁止自动重试，必须人工复核。
 */
export class ApplyJournal {
  constructor(readonly root: string) {
    mkdirSync(root, { recursive: true })
  }

  /** 先校验 sessionId，再解析目录；任何 mkdir 之前完成边界检查。 */
  private dir(sessionId: string): string {
    if (!SESSION.test(sessionId)) throw new Error(`invalid sessionId: ${sessionId}`)
    const dir = join(this.root, sessionId)
    if (!existsSync(dir)) return dir
    const rel = relative(realpathSync.native(this.root), realpathSync.native(dir))
    if (rel.startsWith('..') || isAbsolute(rel)) throw new Error(`session directory escapes journal root: ${dir}`)
    return dir
  }

  private file(sessionId: string): string {
    return join(this.dir(sessionId), 'apply-journal.jsonl')
  }

  record(sessionId: string, proposalId: string, phase: JournalPhase, reason?: string): JournalEntry {
    if (!proposalId.trim()) throw new Error('proposalId is required')
    const dir = this.dir(sessionId)
    const entry: JournalEntry = {
      proposalId,
      phase,
      at: new Date().toISOString(),
      ...(reason === undefined ? {} : { reason }),
    }
    mkdirSync(dir, { recursive: true })
    appendFileSync(this.file(sessionId), `${JSON.stringify(entry)}\n`, 'utf8')
    return entry
  }

  entries(sessionId: string): JournalEntry[] {
    const path = this.file(sessionId)
    if (!existsSync(path)) return []
    return readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => JSON.parse(line) as JournalEntry)
  }

  /** 有 intent 但没有 committed/aborted 的提案：崩溃残留，需人工判定。 */
  pending(sessionId: string): string[] {
    const open = new Set<string>()
    for (const entry of this.entries(sessionId)) {
      if (entry.phase === 'intent') open.add(entry.proposalId)
      else open.delete(entry.proposalId)
    }
    return [...open]
  }
}
