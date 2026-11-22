import { arrayAt, boolAt, child, enumAt, idAt, intAt, optionalAt, recordAt, stringAt } from './validation.js'

export interface CodingQuestion { readonly id: string; readonly text: string; readonly options?: readonly { readonly id: string; readonly label: string }[]; readonly multiple?: boolean }
export interface CodingQuestionAnswer { readonly id: string; readonly selected: readonly string[]; readonly custom?: string }
export interface CodingQuestionRef { readonly questionId: string; readonly turnId: string; readonly callId: string; readonly revision: number }
/** `timed-out` is read-only tolerance for records persisted before questions waited without a deadline. */
export const CODING_QUESTION_STATUSES = ['waiting', 'answered', 'cancelled', 'timed-out', 'invalidated'] as const
export type CodingQuestionStatus = typeof CODING_QUESTION_STATUSES[number]
export interface CodingQuestionView extends CodingQuestionRef { readonly questions: readonly CodingQuestion[]; readonly status: CodingQuestionStatus; readonly answers?: readonly CodingQuestionAnswer[] }
export interface CodingQuestionSubmission extends CodingQuestionRef { readonly answers: readonly CodingQuestionAnswer[] }
export function codingQuestionRefAt(value: unknown, path: string): CodingQuestionRef {
  const row = recordAt(value, path)
  return { questionId: idAt(row['questionId'], child(path, 'questionId')), turnId: idAt(row['turnId'], child(path, 'turnId')), callId: idAt(row['callId'], child(path, 'callId')), revision: intAt(row['revision'], child(path, 'revision'), { min: 1 }) }
}
export function codingQuestionAnswerAt(value: unknown, path: string): CodingQuestionAnswer {
  const row = recordAt(value, path)
  return { id: idAt(row['id'], child(path, 'id')), selected: arrayAt(row['selected'], child(path, 'selected'), idAt), ...(row['custom'] === undefined ? {} : { custom: stringAt(row['custom'], child(path, 'custom'), { min: 1, max: 8192 }) }) }
}
export function codingQuestionViewAt(value: unknown, path: string): CodingQuestionView {
  const row = recordAt(value, path)
  const questions = arrayAt(row['questions'], child(path, 'questions'), (item, field): CodingQuestion => {
    const q = recordAt(item, field)
    const options = optionalAt(q['options'], child(field, 'options'), (entries, at) => arrayAt(entries, at, (option, where) => { const o = recordAt(option, where); return { id: idAt(o['id'], child(where, 'id')), label: stringAt(o['label'], child(where, 'label'), { min: 1, max: 2048 }) } }))
    return { id: idAt(q['id'], child(field, 'id')), text: stringAt(q['text'], child(field, 'text'), { min: 1, max: 8192 }), ...(options === undefined ? {} : { options }), ...(q['multiple'] === undefined ? {} : { multiple: boolAt(q['multiple'], child(field, 'multiple')) }) }
  })
  return { ...codingQuestionRefAt(value, path), questions, status: enumAt(row['status'], child(path, 'status'), CODING_QUESTION_STATUSES), ...(row['answers'] === undefined ? {} : { answers: arrayAt(row['answers'], child(path, 'answers'), codingQuestionAnswerAt) }) }
}
