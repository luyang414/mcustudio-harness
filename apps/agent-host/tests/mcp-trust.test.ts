import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { workspaceLegacyId } from '@agent-desktop/agent-host/workspace-identity'
import { readMcpTrustGrants } from '../src/mcp-trust.ts'

const roots: string[] = []
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), 'mcu-mcp-trust-'))
  roots.push(root)
  return root
}
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

it('rejects trust when the workspace boundary cannot be verified', () => {
  const parent = temp()
  const blocker = join(parent, 'not-a-directory')
  const preferences = join(parent, 'preferences')
  const workspaceRoot = join(blocker, 'project')
  const workspaceId = workspaceLegacyId(workspaceRoot)
  mkdirSync(preferences)
  writeFileSync(blocker, 'file, not a directory', 'utf8')
  writeFileSync(join(preferences, 'mcp-trust.json'), JSON.stringify({
    version: 1,
    grants: [{ workspaceId, serverId: 'fixture', configHash: 'a'.repeat(64) }],
  }), 'utf8')

  expect(readMcpTrustGrants(workspaceRoot, workspaceId, { MCU_PREFERENCE_DIR: preferences })).toEqual([])
})
