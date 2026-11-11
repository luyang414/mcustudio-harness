import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AclSandbox } from '../src/win32/sandbox.ts'

const roots: string[] = []

function temp(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主的删除保护可能拦截
    }
  }
})

describe.runIf(process.platform === 'win32')('AclSandbox: 受限令牌执行', () => {
  it('workspace-write 在用户自有目录启用 Low 完整性并跑通命令', async () => {
    const workspace = temp('mcu-acl-ws-')
    const sandbox = AclSandbox.create({ workspaceRoot: workspace, mode: 'workspace-write', integrity: 'low' })
    try {
      expect(sandbox.enforcement.integrity).toBe('low')
      const result = await sandbox.run('node', ['--version'])
      expect(result.exitCode, `stdout=${result.stdout} stderr=${result.stderr}`).toBe(0)
      expect(result.stdout.trim()).toMatch(/^v\d+\./)
    } finally {
      sandbox.dispose()
    }
  }, 30_000)
})
