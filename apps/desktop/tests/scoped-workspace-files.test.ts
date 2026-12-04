import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { canonicalWorkspaceRoot, workspaceRealPath } from '@agent-desktop/agent-host/workspace-identity'
import { workspaceFiles } from '@agent-desktop/desktop-host/workspace-files'
import { LocalWorkspaces } from '../src/local-workspaces.js'
import { ProjectWindowRegistry } from '../src/project-window-registry.js'
import { readScopedWorkspaceFile } from '../src/scoped-workspace-files.js'

const scope = { workspaceId: 'workspace-b', sessionId: 'same-session' }
const input = { scope, kind: 'stat', path: 'example.md' }
const stat = { kind: 'stat' as const, absolutePath: 'C:/b/example.md', version: 'v1' }
const workspace = { root: 'C:/b', registeredPath: 'C:/alias' }
const projectKey = canonicalWorkspaceRoot(workspace.root)

it('reads only the root authorized by the window and workspace ID', async () => {
  const read = vi.fn(async () => stat)
  const rootFor = (workspaceId: string) => workspaceId === scope.workspaceId ? workspace : undefined
  const project = () => projectKey
  await expect(readScopedWorkspaceFile({ ...input, root: 'C:/other' }, () => true, project, rootFor, read)).resolves.toEqual(stat)
  await expect(readScopedWorkspaceFile({ ...input, scope: { ...scope, workspaceId: 'workspace-a' } }, () => true, project, rootFor, read)).resolves.toBeUndefined()
  await expect(readScopedWorkspaceFile(input, () => false, project, rootFor, read)).resolves.toBeUndefined()
  await expect(readScopedWorkspaceFile(input, () => true, () => 'C:/other', rootFor, read)).resolves.toBeUndefined()
  expect(read).toHaveBeenCalledExactlyOnceWith(workspace.root, { kind: 'stat', path: 'example.md' }, workspace.registeredPath)
})

it('restores the directory and file from disk without the original session or its Host', async () => {
  const base = mkdtempSync(join(tmpdir(), 'desktop-file-window-'))
  try {
    const project = join(base, 'project')
    const other = join(base, 'other')
    mkdirSync(project)
    mkdirSync(other)
    writeFileSync(join(project, '笔记.md'), '工作区内容\n')
    writeFileSync(join(other, '笔记.md'), '其他工程内容\n')
    const registry = new LocalWorkspaces(join(base, 'workspaces.json'), project)
    const workspaceId = registry.currentIdForPath(project)
    const otherId = registry.registerActive(other).workspaceId
    const windows = new ProjectWindowRegistry()
    windows.openProject(project, 'sender')
    const request = (payload: object, id = workspaceId) => readScopedWorkspaceFile(
      { scope: { workspaceId: id, sessionId: 'restored-tab' }, ...payload },
      () => true, () => windows.window('sender')?.projectKey, id => {
        const entry = registry.resolveAny(id)
        return { root: workspaceRealPath(entry.path), registeredPath: entry.path }
      }, workspaceFiles)
    await expect(request({ kind: 'list', path: project })).resolves.toMatchObject({
      kind: 'list', entries: [{ name: '笔记.md', type: 'file' }],
    })
    await expect(request({ kind: 'stat', path: join(project, '笔记.md').replaceAll('\\', '/') })).resolves.toMatchObject({
      kind: 'stat', version: expect.any(String),
    })
    await expect(request({ kind: 'read', path: '笔记.md', offset: 1, limit: 10 })).resolves.toMatchObject({
      kind: 'read', text: '工作区内容',
    })
    await expect(request({ kind: 'stat', path: '笔记.md' }, otherId)).resolves.toBeUndefined()
    await expect(request({ kind: 'stat', path: '../other/笔记.md' })).resolves.toBeUndefined()
    windows.reassignProject('sender', other)
    await expect(request({ kind: 'stat', path: '笔记.md' })).resolves.toBeUndefined()
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

it('drops the result if the workspace is repointed while the read is pending', async () => {
  let current = workspace
  const result = readScopedWorkspaceFile(input, () => true, () => projectKey, () => current, async () => stat)
  current = { ...workspace, root: 'C:/other' }
  await expect(result).resolves.toBeUndefined()
})

it('drops the result if the renderer loses access while the read is pending', async () => {
  let project = projectKey
  const result = readScopedWorkspaceFile(input, () => true, () => project, () => workspace, async () => stat)
  project = 'C:/other'
  await expect(result).resolves.toBeUndefined()
})
