import { expect, it, vi } from 'vitest'
import type { DesktopView, ScopedWorkspaceFileRequest, WorkspaceFileResult } from '@mcustudio/desktop-protocol'
import { createPresentedFileAccess } from '../src/adapters/desktop-client/presented-files'

const view = (workspaceId = 'w1', sessionId = 's1', hostInstanceId = 'h1') => ({
  connection: 'connected', hostInstanceId, snapshot: { coding: { workspaceId, sessionId } },
} as DesktopView)

it('rechecks the current workspace file on each open and uses only the existing preview callback', async () => {
  const path = '/work/final.svg'
  let deleted = false
  const read = vi.fn(async (input: ScopedWorkspaceFileRequest): Promise<WorkspaceFileResult | undefined> => {
    if (input.path !== 'final.svg') return undefined
    if (input.kind === 'stat') return deleted ? { kind: 'stat', absolutePath: path, absent: true }
      : { kind: 'stat', absolutePath: path, bytes: 8, version: 'v1' }
    return { kind: 'readBytes', absolutePath: path, bytes: 8, version: 'v1', offset: 0, base64: 'PA==', eof: false }
  })
  const access = createPresentedFileAccess({ getView: async () => view(), workspaceFile: read })
  const open = vi.fn()
  expect(await access('w1:s1', 'final.svg')).toMatchObject({ status: 'ready' })
  expect(open).not.toHaveBeenCalled()
  expect(await access('w1:s1', 'final.svg', undefined, open)).toMatchObject({ status: 'ready' })
  expect(open).toHaveBeenCalledExactlyOnceWith(path)
  expect(read.mock.calls.map(([request]) => request)).toEqual([
    { kind: 'stat', path: 'final.svg', scope: { workspaceId: 'w1', sessionId: 's1' } },
    { kind: 'readBytes', path: 'final.svg', offset: 0, length: 1, scope: { workspaceId: 'w1', sessionId: 's1' } },
    { kind: 'stat', path: 'final.svg', scope: { workspaceId: 'w1', sessionId: 's1' } },
    { kind: 'readBytes', path: 'final.svg', offset: 0, length: 1, scope: { workspaceId: 'w1', sessionId: 's1' } },
  ])
  deleted = true
  expect(await access('w1:s1', 'final.svg', undefined, open)).toEqual({ status: 'missing' })
  expect(await access('w1:s1', 'escape/final.svg', undefined, open)).toEqual({ status: 'unavailable' })
  expect(open).toHaveBeenCalledTimes(1)
})

it('rejects paths from stale sessions and discards checks that overlap a Host change', async () => {
  const read = vi.fn(async (_input: ScopedWorkspaceFileRequest) => undefined)
  const valid = createPresentedFileAccess({ getView: async () => view(), workspaceFile: read })
  const open = vi.fn()
  expect(await valid('w2:s1', 'final.md', undefined, open)).toEqual({ status: 'unavailable' })
  expect(await valid('w1:s2', 'final.md', undefined, open)).toEqual({ status: 'unavailable' })
  expect(await valid('w1:s1', '../final.md', undefined, open)).toEqual({ status: 'unavailable' })
  expect(read).not.toHaveBeenCalled()
  const getView = vi.fn(async () => view('w1', 's1', 'h2')).mockResolvedValueOnce(view())
  const stale = createPresentedFileAccess({ getView, async workspaceFile(input) {
    if (input.kind === 'stat') return { kind: 'stat', absolutePath: '/work/final.md', bytes: 3, version: 'v1' }
    return { kind: 'read', absolutePath: '/work/final.md', bytes: 3, version: 'v1', offset: 1, text: 'ok', lines: 1, eof: true }
  } })
  expect(await stale('w1:s1', 'final.md', undefined, open)).toEqual({ status: 'unavailable' })
  expect(open).not.toHaveBeenCalled()
})

it('offers a spreadsheet preview but does not try to launch an unavailable Office converter', async () => {
  const read = vi.fn(async (input: ScopedWorkspaceFileRequest) => input.kind === 'stat'
    ? { kind: 'stat' as const, absolutePath: '/work/' + input.path, bytes: 3, version: 'v1' }
    : { kind: 'readBytes' as const, absolutePath: '/work/' + input.path, bytes: 3, version: 'v1', offset: 0, eof: false, base64: 'AA==' })
  const access = createPresentedFileAccess({ getView: async () => view(), workspaceFile: read })
  const open = vi.fn()
  expect(await access('w1:s1', 'report.docx', undefined, open)).toEqual({ status: 'unavailable' })
  expect(await access('w1:s1', 'diagram.pptx', undefined, open)).toEqual({ status: 'unavailable' })
  expect(await access('w1:s1', 'peripherals.xlsx', undefined, open)).toEqual({ status: 'ready', absolutePath: '/work/peripherals.xlsx' })
  expect(open).toHaveBeenCalledExactlyOnceWith('/work/peripherals.xlsx')
  expect(read.mock.calls.map(([request]) => request.kind)).toEqual(['stat', 'stat', 'stat', 'readBytes'])
})
