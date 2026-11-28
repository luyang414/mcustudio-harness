import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { workspaceCanonicalId, workspaceLegacyId } from '@agent-desktop/agent-host/workspace-identity'
import { migrateKnowledgeWorkspaceIds, migratePermissionGrantWorkspaceIds, workspaceIdMappings } from '../src/workspace-id-migration.js'

const roots: string[] = []
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-workspace-migration-'))
  roots.push(root)
  return root
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

it('maps both the legacy and path-derived canonical ID to a saved workspace ID', () => {
  const workspace = join(temp(), 'project')
  mkdirSync(workspace)
  const saved = `workspace-${'f'.repeat(64)}`
  const mappings = workspaceIdMappings([{ path: workspace, workspaceId: saved }])
  expect(mappings.get(workspaceLegacyId(workspace))).toBe(saved)
  expect(mappings.get(workspaceCanonicalId(workspace))).toBe(saved)
})

it('copies legacy knowledge bindings and history to the canonical workspace id', () => {
  const root = temp()
  const workspace = join(root, 'project')
  mkdirSync(workspace)
  const legacy = workspaceLegacyId(workspace)
  const current = 'workspace-canonical'
  const knowledge = join(root, 'knowledge')
  mkdirSync(join(knowledge, 'projects'), { recursive: true })
  mkdirSync(join(knowledge, 'history', legacy), { recursive: true })
  writeFileSync(join(knowledge, 'projects', `${legacy}.json`), '{"binding":true}', 'utf8')
  writeFileSync(join(knowledge, 'history', legacy, 'session.jsonl'), '{"record":true}', 'utf8')

  const mappings = workspaceIdMappings([{ path: workspace, workspaceId: current }])
  expect(mappings.get(legacy)).toBe(current)
  migrateKnowledgeWorkspaceIds(knowledge, mappings)
  expect(readFileSync(join(knowledge, 'projects', `${current}.json`), 'utf8')).toBe('{"binding":true}')
  expect(readFileSync(join(knowledge, 'history', current, 'session.jsonl'), 'utf8')).toBe('{"record":true}')
  expect(readFileSync(join(knowledge, 'projects', `${legacy}.json`), 'utf8')).toBe('{"binding":true}')
})

it('missing legacy bindings are skipped and do not stop other workspaces', () => {
  const root = temp()
  const knowledge = join(root, 'knowledge')
  const first = 'workspace-old-a'
  const second = 'workspace-old-b'
  mkdirSync(join(knowledge, 'projects'), { recursive: true })
  writeFileSync(join(knowledge, 'projects', `${first}.json`), '{"binding":true}', 'utf8')
  const problems = migrateKnowledgeWorkspaceIds(knowledge, new Map([
    [first, 'workspace-new-a'], [second, 'workspace-new-b'],
  ]))
  expect(problems).toEqual([])
  expect(readFileSync(join(knowledge, 'projects', 'workspace-new-a.json'), 'utf8')).toBe('{"binding":true}')
  expect(existsSync(join(knowledge, 'projects', 'workspace-new-b.json'))).toBe(false)
})

it('rewrites permission grant workspace IDs and keeps the newest duplicate session grant', () => {
  const root = temp()
  const file = join(root, 'permission-grants.json')
  writeFileSync(file, JSON.stringify({
    version: 1,
    grants: [
      { workspaceId: 'workspace-old', sessionId: 's1', mode: 'read-only', confirmedAt: 1 },
      { workspaceId: 'workspace-new', sessionId: 's1', mode: 'workspace-write', confirmedAt: 3 },
      { workspaceId: 'workspace-unknown', sessionId: 's2', mode: 'workspace-write', confirmedAt: 2 },
    ],
  }), 'utf8')
  migratePermissionGrantWorkspaceIds(file, new Map([['workspace-old', 'workspace-new']]))
  expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
    grants: [
      { workspaceId: 'workspace-new', sessionId: 's1', mode: 'workspace-write' },
      { workspaceId: 'workspace-unknown', sessionId: 's2' },
    ],
  })
})
