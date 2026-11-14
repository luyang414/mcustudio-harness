import { randomUUID } from 'node:crypto'
import { codingQuestionViewAt, type CodingQuestionView, type CodingQuestionSubmission } from '../../../packages/desktop-protocol/src/coding-questions.js'

export const QUESTION_METADATA = 'desktop.questions'
export class CodingQuestions {
  private rows: CodingQuestionView[] = []
  private pending = new Map<string, (value: { content: { type: 'text'; text: string }[]; details: Record<string, unknown>; isError?: boolean }) => void>()
  constructor(
    private readonly persist: (rows: readonly CodingQuestionView[]) => void,
    private readonly changed?: (question: CodingQuestionView) => void,
    private readonly ttlMs = 300_000,
    private readonly now: () => number = Date.now,
  ) {}
  views(): readonly CodingQuestionView[] { return this.rows.map(row => ({ ...row })) }
  restore(values: readonly unknown[]): void {
    this.closeAll('invalidated')
    const invalidated = values.some(value => {
      try { return codingQuestionViewAt(value, 'question').status === 'waiting' } catch { return false }
    })
    this.rows = values.flatMap((value) => { try { const row = codingQuestionViewAt(value, 'question'); return [{ ...row, status: row.status === 'waiting' ? 'invalidated' as const : row.status }] } catch { return [] } })
    if (invalidated) try { this.persist(this.views()) } catch { /* In-memory invalidation still prevents a stale answer from being used. */ }
  }
  attach(id: string): { question?: CodingQuestionView; remainingMs: number } {
    let row = this.rows.find(item => item.questionId === id)
    if (row?.status === 'waiting' && this.now() >= row.expiresAt) {
      this.close(id, 'timed-out')
      row = this.rows.find(item => item.questionId === id)
    }
    return { ...(row === undefined ? {} : { question: row }), remainingMs: row?.status === 'waiting' ? Math.max(0, row.expiresAt - this.now()) : 0 }
  }
  attachCall(callId: string): { question?: CodingQuestionView; remainingMs: number } {
    const row = [...this.rows].reverse().find(item => item.callId === callId && item.status === 'waiting')
    return row === undefined ? { remainingMs: 0 } : this.attach(row.questionId)
  }
  ask(turnId: string, callId: string, params: unknown, signal?: AbortSignal) {
    const row = codingQuestionViewAt({ ...(params as object), questionId: randomUUID(), turnId, callId, revision: 1, status: 'waiting', expiresAt: this.now() + this.ttlMs }, 'ask_user')
    if (row.questions.length === 0 || row.questions.length > 8 || new Set(row.questions.map(q => q.id)).size !== row.questions.length || row.questions.some(q => (q.options?.length ?? 0) > 20 || new Set(q.options?.map(o => o.id)).size !== (q.options?.length ?? 0))) throw new Error('Invalid questions')
    if (signal?.aborted) return Promise.resolve({ content: [{ type: 'text' as const, text: 'Question cancelled.' }], details: { status: 'cancelled' }, isError: true })
    this.rows.push(row)
    // Persist before exposing the wait. A failed write must not create a live question.
    try { this.persist(this.views()) } catch (error) { this.rows.pop(); throw error }
    return new Promise<{ content: { type: 'text'; text: string }[]; details: Record<string, unknown>; isError?: boolean }>(resolve => {
      const timer = setTimeout(() => this.close(row.questionId, 'timed-out'), this.ttlMs)
      timer.unref?.()
      const abort = () => this.close(row.questionId, 'cancelled')
      this.pending.set(row.questionId, value => { clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve(value) })
      signal?.addEventListener('abort', abort, { once: true })
      this.changed?.(row)
    })
  }
  answer(input: CodingQuestionSubmission): { accepted: boolean; code?: string } {
    const row = this.rows.find(q => q.questionId === input.questionId)
    if (row?.status !== 'waiting' || !this.pending.has(row.questionId) || row.turnId !== input.turnId || row.callId !== input.callId || row.revision !== input.revision) return { accepted: false, code: 'question/invalidated' }
    if (this.now() >= row.expiresAt) { this.close(row.questionId, 'timed-out'); return { accepted: false, code: 'question/timed-out' } }
    if (input.answers.length !== row.questions.length || new Set(input.answers.map(a => a.id)).size !== row.questions.length) return { accepted: false, code: 'question/invalid-answer' }
    for (const q of row.questions) {
      const answer = input.answers.find(a => a.id === q.id)
      if (answer === undefined || !Array.isArray(answer.selected) || new Set(answer.selected).size !== answer.selected.length || (!q.multiple && answer.selected.length > 1) || answer.selected.some(id => !q.options?.some(option => option.id === id)) || (answer.custom !== undefined && (answer.custom.trim() === '' || answer.custom.length > 8192)) || (answer.selected.length === 0 && !answer.custom?.trim())) return { accepted: false, code: 'question/invalid-answer' }
    }
    const answered: CodingQuestionView = { ...row, status: 'answered', answers: input.answers.map(a => ({ ...a, selected: [...a.selected] })) }
    const next = this.rows.map(q => q === row ? answered : q)
    try { this.persist(next) } catch { return { accepted: false, code: 'question/persist-failed' } }
    this.rows = next
    const finish = this.pending.get(row.questionId)!
    this.pending.delete(row.questionId)
    const dshAnswers = answered.answers?.map(answer => ({ id: answer.id,
      selected: answer.selected.map(id => row.questions.find(question => question.id === answer.id)?.options?.find(option => option.id === id)?.label ?? id),
      ...(answer.custom === undefined ? {} : { custom: answer.custom }) })) ?? []
    finish({ content: [{ type: 'text', text: JSON.stringify({ answers: dshAnswers }) }], details: { questionId: row.questionId, status: 'answered', answers: answered.answers } })
    this.changed?.(answered)
    return { accepted: true }
  }
  close(id: string, status: 'cancelled' | 'timed-out' | 'invalidated'): boolean {
    const row = this.rows.find(q => q.questionId === id)
    if (row?.status !== 'waiting') return false
    this.rows = this.rows.map(q => q === row ? { ...q, status } : q)
    try { this.persist(this.views()) } catch { /* Keep the in-memory terminal state and settle the lost wait. */ } finally {
      const finish = this.pending.get(id); this.pending.delete(id)
      finish?.({ content: [{ type: 'text', text: 'Question ' + status + '; no user answer was provided. Stop this turn.' }], details: { questionId: id, status }, isError: true })
      this.changed?.({ ...row, status })
    }
    return true
  }
  closeAll(status: 'cancelled' | 'timed-out' | 'invalidated'): void { for (const row of this.rows) if (row.status === 'waiting') this.close(row.questionId, status) }
}
