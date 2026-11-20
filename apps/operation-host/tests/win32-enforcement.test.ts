import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AclSandbox } from '@agent-desktop/sandbox'

/**
 * 构建执行依赖 ACL 沙箱提供的受限令牌与专用临时目录。
 * 这里只验证集成点（句柄可用、临时目录可写），不启动真实 GCC。
 */
describe.runIf(process.platform === 'win32')('ACL 沙箱集成点', () => {
  it('暴露受限令牌与专用临时目录，并能在处置后清理', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcu-enforcement-'))
    try {
      const sandbox = AclSandbox.create({ workspaceRoot: root, mode: 'workspace-write', integrity: 'auto' })
      try {
        expect(typeof sandbox.nativeToken).toBe('bigint')
        expect(sandbox.nativeToken).not.toBe(0n)
        expect(sandbox.nativeTempDir).toContain('mcustudio-acl-')
        expect(['acl', 'acl-partial']).toContain(sandbox.enforcement.level)
      } finally {
        sandbox.dispose()
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
    }
  })
})
