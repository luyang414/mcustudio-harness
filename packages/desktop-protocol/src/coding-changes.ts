import { arrayAt, boolAt, child, enumAt, idAt, optionalAt, pathAt, recordAt, stringArrayAt, textAt } from './validation.js'
export type CodingChangeOrigin = 'file-tool' | 'turn-change' | 'preexisting'
export type CodingChangeScanState = 'complete' | 'incomplete' | 'unavailable'
export interface CodingChangeScan { readonly state: CodingChangeScanState; readonly message?: string }
export interface CodingChangeFile { readonly path: string; readonly revertible: boolean; readonly reason?: string; readonly origin: CodingChangeOrigin; readonly preexisting?: boolean }
export interface CodingChangePreview { readonly revision: string; readonly allowed: boolean; readonly reason?: string; readonly files: readonly CodingChangeFile[]; readonly scan?: CodingChangeScan }
export interface CodingGitStatus { readonly state: 'available' | 'not-repository' | 'unavailable' | 'failed'; readonly status: string; readonly diff: string; readonly stagedDiff: string; readonly untracked: readonly string[]; readonly truncated: boolean; readonly message?: string }
export interface CodingChangesView { readonly git: CodingGitStatus; readonly revert: CodingChangePreview }
export function codingChangePreviewAt(value: unknown, path: string): CodingChangePreview {
  const row = recordAt(value, path)
  const scan = optionalAt(row['scan'], child(path, 'scan'), (entry, at) => {
    const record = recordAt(entry, at)
    const message = optionalAt(record['message'], child(at, 'message'), textAt)
    return { state: enumAt(record['state'], child(at, 'state'), ['complete', 'incomplete', 'unavailable'] as const),
      ...(message === undefined ? {} : { message }) }
  })
  return { revision: idAt(row['revision'], child(path, 'revision')), allowed: boolAt(row['allowed'], child(path, 'allowed')),
    ...(row['reason'] === undefined ? {} : { reason: textAt(row['reason'], child(path, 'reason')) }),
    files: arrayAt(row['files'], child(path, 'files'), (value, where) => { const item = recordAt(value, where)
      return { path: pathAt(item['path'], child(where, 'path')), revertible: boolAt(item['revertible'], child(where, 'revertible')),
        ...(item['reason'] === undefined ? {} : { reason: textAt(item['reason'], child(where, 'reason')) }),
        origin: item['origin'] === undefined ? 'file-tool' : enumAt(item['origin'], child(where, 'origin'), ['file-tool', 'turn-change', 'preexisting'] as const),
        ...(item['preexisting'] === undefined ? {} : { preexisting: boolAt(item['preexisting'], child(where, 'preexisting')) }) } }),
    ...(scan === undefined ? {} : { scan }) }
}
export function codingChangesViewAt(value: unknown, path = 'result'): CodingChangesView {
  const row = recordAt(value, path)
  const gitPath = child(path, 'git')
  const git = recordAt(row['git'], gitPath)
  const message = optionalAt(git['message'], child(gitPath, 'message'), textAt)
  const status: CodingGitStatus = { state: enumAt(git['state'], child(gitPath, 'state'), ['available', 'not-repository', 'unavailable', 'failed']),
    status: textAt(git['status'], child(gitPath, 'status')), diff: textAt(git['diff'], child(gitPath, 'diff')),
    stagedDiff: textAt(git['stagedDiff'], child(gitPath, 'stagedDiff')), untracked: stringArrayAt(git['untracked'], child(gitPath, 'untracked')),
    truncated: boolAt(git['truncated'], child(gitPath, 'truncated')), ...(message === undefined ? {} : { message }) }
  return { git: status, revert: codingChangePreviewAt(row['revert'], child(path, 'revert')) }
}
