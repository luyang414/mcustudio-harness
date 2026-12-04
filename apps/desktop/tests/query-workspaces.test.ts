import { expect, it, vi } from 'vitest'
import { HostRpcError } from '../src/host-client.js'
import { queryWhileCurrent, queryWorkspaces } from '../src/query-workspaces.js'

it('keeps healthy workspaces when one state root is invalid', () => {
  const skipped: string[] = []
  const rows = [
    { workspaceId: 'workspace-a', title: 'A', path: 'C:/a' },
    { workspaceId: 'workspace-b', title: 'B', path: 'C:/b' },
  ]
  const workspaces = queryWorkspaces(rows, (workspaceId) => {
    if (workspaceId === 'workspace-a') throw new Error('state root is a link')
    return `C:/home/workspaces/${workspaceId}`
  }, workspaceId => skipped.push(workspaceId))
  expect(workspaces.map(row => row.workspaceId)).toEqual(['workspace-b'])
  expect(skipped).toEqual(['workspace-a'])
})

it('returns cancellation for a stale query before or after Host dispatch', async () => {
  let current = false
  const read = vi.fn(async () => ({ kind: 'skills' as const, version: 'v1', skills: [], diagnostics: [] }))
  await expect(queryWhileCurrent(() => current, read)).resolves.toMatchObject({ kind: 'error', code: 'cancelled' })
  expect(read).not.toHaveBeenCalled()

  current = true
  const inFlight = queryWhileCurrent(() => current, read)
  current = false
  await expect(inFlight).resolves.toMatchObject({ kind: 'error', code: 'cancelled' })
  expect(read).toHaveBeenCalledOnce()
})

it('handles Host-side context loss before the new view arrives and surfaces unexpected failures', async () => {
  await expect(queryWhileCurrent(() => true, async () => {
    throw new HostRpcError('not-found', 'Inactive Coding query context')
  })).resolves.toMatchObject({ kind: 'error', code: 'cancelled' })
  await expect(queryWhileCurrent(() => true, async () => {
    throw new HostRpcError('bad-params', 'bad reply')
  })).rejects.toThrow('bad reply')
})
