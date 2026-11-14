import { arrayAt, boolAt, child, enumAt, idAt, optionalAt, recordAt, stringAt, textAt } from './validation.js'
export interface CodingChangeFile { readonly path: string; readonly revertible: boolean; readonly reason?: string }
export interface CodingChangePreview { readonly revision: string; readonly allowed: boolean; readonly reason?: string; readonly files: readonly CodingChangeFile[] }
export interface CodingGitStatus { readonly state: 'available' | 'not-repository' | 'unavailable' | 'failed'; readonly status: string; readonly diff: string; readonly stagedDiff: string; readonly untracked: readonly string[]; readonly truncated: boolean; readonly message?: string }
export interface CodingChangesView { readonly git: CodingGitStatus; readonly revert: CodingChangePreview }
export function codingChangePreviewAt(value: unknown, path: string): CodingChangePreview {
  const row = recordAt(value, path)
  return { revision: idAt(row['revision'], child(path, 'revision')), allowed: boolAt(row['allowed'], child(path, 'allowed')), ...(row['reason'] === undefined ? {} : { reason: textAt(row['reason'], child(path, 'reason')) }), files: arrayAt(row['files'], child(path, 'files'), (value, where) => { const item = recordAt(value, where); return { path: stringAt(item['path'], child(where, 'path')), revertible: boolAt(item['revertible'], child(where, 'revertible')), ...(item['reason'] === undefined ? {} : { reason: textAt(item['reason'], child(where, 'reason')) }) } }) }
}
export function codingChangesViewAt(value: unknown, path = 'result'): CodingChangesView {
  const row = recordAt(value, path), git = recordAt(row['git'], child(path, 'git'))
  const message = optionalAt(git['message'], child(child(path, 'git'), 'message'), stringAt)
  const status: CodingGitStatus = { state: enumAt(git['state'], child(child(path, 'git'), 'state'), ['available', 'not-repository', 'unavailable', 'failed']),
    status: stringAt(git['status'], child(child(path, 'git'), 'status')), diff: stringAt(git['diff'], child(child(path, 'git'), 'diff')),
    stagedDiff: stringAt(git['stagedDiff'], child(child(path, 'git'), 'stagedDiff')), untracked: arrayAt(git['untracked'], child(child(path, 'git'), 'untracked'), stringAt),
    truncated: boolAt(git['truncated'], child(child(path, 'git'), 'truncated')), ...(message === undefined ? {} : { message }) }
  return { git: status, revert: codingChangePreviewAt(row['revert'], child(path, 'revert')) }
}
