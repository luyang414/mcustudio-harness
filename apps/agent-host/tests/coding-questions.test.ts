import { codingFixture } from './coding-fixture.js'
const fixture = codingFixture()
import { describe, it, expect, vi } from 'vitest'
import { CodingQuestions } from '../src/coding-questions.js'

describe('CodingQuestions', () => {
  it('notifies only the changed question so an old cancellation cannot abort a later question', async () => {
    const changes: string[] = []
    const manager = new CodingQuestions(() => undefined, question => changes.push(question?.status ?? 'missing'))
    const first = manager.ask('turn-1', 'call-1', { questions: [{ id: 'q1', text: 'First?' }] })
    const firstView = manager.views()[0]!
    manager.close(firstView.questionId, 'cancelled')
    await first
    const second = manager.ask('turn-2', 'call-2', { questions: [{ id: 'q2', text: 'Second?' }] })
    expect(changes).toEqual(['waiting', 'cancelled', 'waiting'])
    manager.closeAll('invalidated')
    await second
  })

  it('waits without a deadline and invalidates an unanswered question on restart', async () => {
    vi.useFakeTimers()
    try {
      const writes: (readonly unknown[])[] = []
      const manager = new CodingQuestions(rows => { writes.push(rows) })
      const pending = manager.ask('turn', 'call', { questions: [{ id: 'q', text: 'Still waiting?' }] })
      const view = manager.views()[0]!
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
      expect(manager.views()[0]?.status).toBe('waiting')
      expect(writes).toHaveLength(1)
      expect(manager.answer({ questionId: view.questionId, turnId: 'turn', callId: 'call', revision: 1,
        answers: [{ id: 'q', selected: [], custom: 'Answered a day later' }] }).accepted).toBe(true)
      expect((await pending).details).toMatchObject({ status: 'answered' })
      const restored = new CodingQuestions(rows => { writes.push(rows) })
      restored.restore([{ ...view, status: 'waiting' }])
      expect(restored.views()[0]?.status).toBe('invalidated')
      expect(writes.at(-1)?.[0]).toMatchObject({ status: 'invalidated' })
    } finally { vi.useRealTimers() }
  })

  it('validates answers and settles the original tool exactly once', async () => {
    const manager = new CodingQuestions(() => undefined)
    const result = manager.ask('turn', 'call', { questions: [{ id: 'q', text: 'Choose', options: [{ id: 'a', label: 'A' }], multiple: false }] })
    const view = manager.views()[0]!
    expect(manager.answer({ questionId: view.questionId, turnId: 'other', callId: 'call', revision: 1, answers: [{ id: 'q', selected: ['a'] }] }).accepted).toBe(false)
    expect(manager.answer({ questionId: view.questionId, turnId: 'turn', callId: 'call', revision: 1, answers: [{ id: 'q', selected: ['bad'] }] }).accepted).toBe(false)
    expect(manager.answer({ questionId: view.questionId, turnId: 'turn', callId: 'call', revision: 1, answers: [{ id: 'q', selected: [], custom: ' ' }] }).accepted).toBe(false)
    const answer = { questionId: view.questionId, turnId: 'turn', callId: 'call', revision: 1, answers: [{ id: 'q', selected: ['a'] }] }
    expect(manager.answer(answer).accepted).toBe(true)
    expect(manager.answer(answer).accepted).toBe(false)
    expect((await result).details).toMatchObject({ answers: [{ id: 'q', selected: ['a'] }] })
    expect(manager.views()[0]?.status).toBe('answered')
  })

  it('keeps each reused call ID question answerable until it settles', async () => {
    const manager = new CodingQuestions(() => undefined)
    const firstResult = manager.ask('turn-1', 'reused-call', { questions: [{ id: 'first', text: 'First?' }] })
    const first = manager.views()[0]!
    expect(manager.answer({ questionId: first.questionId, turnId: first.turnId, callId: first.callId, revision: first.revision,
      answers: [{ id: 'first', selected: [], custom: 'Continue' }] }).accepted).toBe(true)
    await firstResult
    const secondResult = manager.ask('turn-2', 'reused-call', { questions: [{ id: 'second', text: 'Second?' }] })
    const second = manager.views().at(-1)!
    expect(second.status).toBe('waiting')
    expect(manager.answer({ questionId: second.questionId, turnId: second.turnId, callId: second.callId, revision: second.revision,
      answers: [{ id: 'second', selected: [], custom: 'Continue' }] }).accepted).toBe(true)
    await secondResult
    manager.closeAll('cancelled')
  })

  it('does not revive restarted promises when a question is restored', async () => {
    const manager = new CodingQuestions(() => undefined)
    const result = manager.ask('turn', 'call', { questions: [{ id: 'q', text: 'Why?' }] })
    manager.closeAll('cancelled')
    expect((await result).isError).toBe(true)
    const restored = new CodingQuestions(() => undefined)
    restored.restore(manager.views().map(row => ({ ...row, status: 'waiting' })))
    expect(restored.views()[0]?.status).toBe('invalidated')
    expect(restored.answer({ questionId: restored.views()[0]!.questionId, turnId: 'turn', callId: 'call', revision: 1,
      answers: [{ id: 'q', selected: [], custom: 'late' }] }).accepted).toBe(false)
  })
})

it('resolves exactly one real Pi tool result and continues in the same session', async () => {
  const service = await fixture.open(fixture.temp(), [{ toolCalls: [{ id: 'ask', name: 'ask_user', arguments: { questions: [{ id: 'q', text: 'What next?' }] } }] }, { text: 'continued' }])
  await service.start()
  const pending = service.prompt('Ask me first')
  for (let n = 0; n < 100 && !service.snapshot().coding?.questions?.length; n++) await new Promise(resolve => setTimeout(resolve, 10))
  const question = service.snapshot().coding!.questions![0]!
  const answer = { questionId: question.questionId, turnId: question.turnId, callId: question.callId, revision: question.revision, answers: [{ id: 'q', selected: [], custom: 'Proceed' }] }
  expect(await service.answerQuestion(answer)).toEqual({ accepted: true })
  expect((await service.answerQuestion(answer)).accepted).toBe(false)
  await pending
  expect(service.snapshot().coding!.messages.flatMap(row => row.blocks).filter(block => block.type === 'tool-call' && block.name === 'ask_user')).toHaveLength(1)
  expect(service.snapshot().coding!.messages.flatMap(row => row.blocks).some(block => block.type === 'text' && block.text === 'continued')).toBe(true)
})

it('does not abort a new question because an earlier question was cancelled', async () => {
  const service = await fixture.open(fixture.temp(), [
    { toolCalls: [{ id: 'ask-first', name: 'ask_user', arguments: { questions: [{ id: 'q1', text: 'First?' }] } }] },
    { toolCalls: [{ id: 'ask-second', name: 'ask_user', arguments: { questions: [{ id: 'q2', text: 'Second?' }] } }] },
    { text: 'continued after second answer' },
  ])
  await service.start()
  const firstTurn = service.prompt('first')
  for (let n = 0; n < 100 && !service.snapshot().coding?.questions?.some(question => question.callId === 'ask-first'); n++) await new Promise(resolve => setTimeout(resolve, 10))
  const first = service.snapshot().coding!.questions!.find(question => question.callId === 'ask-first')!
  expect(await service.cancelQuestion(first)).toBe(true)
  await firstTurn
  const secondTurn = service.prompt('second')
  for (let n = 0; n < 100 && !service.snapshot().coding?.questions?.some(question => question.callId === 'ask-second'); n++) await new Promise(resolve => setTimeout(resolve, 10))
  const second = service.snapshot().coding!.questions!.find(question => question.callId === 'ask-second')
  expect(second?.status).toBe('waiting')
  if (second === undefined) return
  expect(await service.answerQuestion({ questionId: second.questionId, turnId: second.turnId, callId: second.callId, revision: second.revision,
    answers: [{ id: 'q2', selected: [], custom: 'Continue' }] })).toEqual({ accepted: true })
  await secondTurn
  expect(service.snapshot().coding!.messages.flatMap(row => row.blocks).some(block => block.type === 'text' && block.text === 'continued after second answer')).toBe(true)
})
