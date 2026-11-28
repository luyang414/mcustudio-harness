import { expect, it } from 'vitest'
import { queryWorkspaces } from '../src/query-workspaces.js'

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
