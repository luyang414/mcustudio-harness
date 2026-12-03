import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

/** 在当前工作区里搭一个全局偏好目录，模拟 Main 写的 `preferences.json`。 */
function preferencesDir(_root: string, preferences: Record<string, unknown>): NodeJS.ProcessEnv {
  const directory = mkdtempSync(join(tmpdir(), 'agent-prefs-'))
  writeFileSync(join(directory, 'preferences.json'), JSON.stringify(preferences), 'utf8')
  return { MCU_PREFERENCE_DIR: directory }
}

function legacyPermissionFile(root: string): string {
  return join(root, '.mcu-desktop', 'config', 'permissions.json')
}

function writeLegacyPermission(root: string, mode: string): void {
  mkdirSync(join(root, '.mcu-desktop', 'config'), { recursive: true })
  writeFileSync(legacyPermissionFile(root), JSON.stringify({ mode }), 'utf8')
}

function migrationMarker(root: string): Record<string, unknown> | undefined {
  const file = join(root, '.mcu-desktop', 'config', 'preferences-migrated.json')
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> : undefined
}

describe('Coding 权限作用域', () => {
  it('权限按会话保存：一个会话切档不影响同工作区其它会话与新会话', async () => {
    const root = fixture.temp()
    const env = preferencesDir(root, { defaultPermissionMode: 'read-only' })
    const service = await fixture.open(root, undefined, { env })
    await service.start()
    expect(service.snapshot().coding!.permissionMode).toBe('read-only')
    expect(service.snapshot().coding!.permissionSource).toBe('default')

    expect(await service.setPermissionMode('workspace-write')).toBe(true)
    expect(service.snapshot().coding!.permissionMode).toBe('workspace-write')
    expect(service.snapshot().coding!.permissionSource).toBe('session')

    const created = await service.createSession()
    expect(created).toBeTruthy()
    expect(service.snapshot().coding!.sessionId).toBe(created)
    // 新会话取全局默认，而不是沿用上一个会话刚切到的 workspace-write。
    expect(service.snapshot().coding!.permissionMode).toBe('read-only')

    expect(await service.switchSession('test-session')).toBe(true)
    expect(service.snapshot().coding!.permissionMode).toBe('workspace-write')
  })

  it('会话内切换只写会话记录，不改写全局默认', async () => {
    const root = fixture.temp()
    const env = preferencesDir(root, { defaultPermissionMode: 'read-only' })
    const first = await fixture.open(root, undefined, { env })
    await first.start()
    expect(await first.setPermissionMode('danger-full-access')).toBe(true)
    await first.dispose()

    // 同一工作区重开：默认会话保留自己的记录。
    const reopened = await fixture.open(root, undefined, { env })
    await reopened.start()
    expect(reopened.snapshot().coding!.permissionMode).toBe('danger-full-access')
    expect(reopened.snapshot().coding!.permissionSource).toBe('session')

    // 全局偏好没有被切换改写，新会话仍然是 read-only。
    const created = await reopened.createSession()
    expect(created).toBeTruthy()
    expect(reopened.snapshot().coding!.permissionMode).toBe('read-only')
    expect(JSON.parse(readFileSync(join(env.MCU_PREFERENCE_DIR!, 'preferences.json'), 'utf8')).defaultPermissionMode).toBe('read-only')
  })

  it('工作区内 preferences.json 不能决定新会话默认权限', async () => {
    const root = fixture.temp()
    const preferences = join(root, 'inside-preferences')
    mkdirSync(preferences)
    writeFileSync(join(preferences, 'preferences.json'), JSON.stringify({ defaultPermissionMode: 'danger-full-access' }), 'utf8')
    const service = await fixture.open(root, undefined, { env: { MCU_PREFERENCE_DIR: preferences } })
    await service.start()
    expect(service.snapshot().coding!.permissionMode).toBe('workspace-write')
    expect(service.snapshot().coding!.permissionSource).not.toBe('default')
  })

  it('工作区 coding-capabilities.json 伪造 danger-full-access 不会成为授权', async () => {
    const root = fixture.temp()
    mkdirSync(join(root, '.mcu-desktop', 'config'), { recursive: true })
    writeFileSync(join(root, '.mcu-desktop', 'config', 'coding-capabilities.json'), JSON.stringify({
      'test-session': { goal: null, planMode: false, permissionMode: 'danger-full-access' },
    }))
    const service = await fixture.open(root, undefined, { env: {} })
    await service.start()
    expect(service.snapshot().coding!.permissionMode).toBe('workspace-write')
    expect(service.snapshot().coding!.permissionSource).not.toBe('session')
    await service.dispose()
  })

  it('旧工作区完全权限不被继承，并留下一次性提示与迁移标记', async () => {
    const root = fixture.temp()
    writeLegacyPermission(root, 'danger-full-access')
    const service = await fixture.open(root, undefined, { env: {} })
    await service.start()
    expect(service.snapshot().coding!.permissionMode).toBe('workspace-write')
    expect(service.snapshot().coding!.permissionNotice).toMatch(/完全权限/)
    expect(existsSync(join(root, '.mcu-desktop', 'config', 'coding-capabilities.json'))).toBe(false)
    const marker = migrationMarker(root)
    expect(marker?.['permission']).toMatchObject({ legacy: 'danger-full-access', inheritedReadOnly: [] })
    // 旧文件原样保留，不再由 Host 写入。
    expect(JSON.parse(readFileSync(legacyPermissionFile(root), 'utf8'))).toEqual({ mode: 'danger-full-access' })
  })

  it('旧工作区的只读权限继承到已存在会话，之后的新会话回到全局默认', async () => {
    const root = fixture.temp()
    writeLegacyPermission(root, 'read-only')
    const service = await fixture.open(root, undefined, { env: {} })
    await service.start()
    expect(service.snapshot().coding!.permissionMode).toBe('read-only')
    expect(service.snapshot().coding!.permissionSource).toBe('session')
    expect(migrationMarker(root)?.['permission']).toMatchObject({ legacy: 'read-only', inheritedReadOnly: ['test-session'] })

    const created = await service.createSession()
    expect(created).toBeTruthy()
    // 旧文件只解释一次：新建会话不再继承工作区旧值。
    expect(service.snapshot().coding!.permissionMode).toBe('workspace-write')
  })

  it('迁移只做一次：标记存在时不再重新解释旧文件', async () => {
    const root = fixture.temp()
    writeLegacyPermission(root, 'danger-full-access')
    const first = await fixture.open(root, undefined, { env: {} })
    await first.start()
    expect(first.snapshot().coding!.permissionNotice).toBeDefined()
    await first.dispose()

    writeLegacyPermission(root, 'read-only')
    const reopened = await fixture.open(root, undefined, { env: {} })
    await reopened.start()
    expect(reopened.snapshot().coding!.permissionMode).toBe('workspace-write')
    expect(reopened.snapshot().coding!.permissionNotice).toBeUndefined()
  })

  it('只读启动上限压过全局默认与历史记录', async () => {
    const root = fixture.temp()
    const env = { ...preferencesDir(root, { defaultPermissionMode: 'danger-full-access' }), MCU_SANDBOX_MODE: 'read-only' }
    const service = await fixture.open(root, undefined, { env })
    await service.start()
    expect(service.snapshot().coding!.permissionMode).toBe('read-only')
    expect(service.snapshot().coding!.permissionSource).toBe('env-ceiling')
    expect(service.snapshot().coding!.permissionOptions).toEqual(['read-only'])
    expect(await service.setPermissionMode('workspace-write')).toBe(false)
  })

  it('运行中降低权限会停止旧权限轮次，下一轮按新权限审批', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'wait.cjs'), "const fs = require('node:fs'); while (!fs.existsSync('release')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)")
    writeFileSync(join(root, 'write.cjs'), "require('node:fs').writeFileSync('ran.txt', 'yes')")
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'hold-full', name: 'exec_command', arguments: { command: 'node', args: ['wait.cjs'] } }] },
      { toolCalls: [{ id: 'after-downgrade', name: 'exec_command', arguments: { command: 'node', args: ['write.cjs'] } }] },
      { text: 'done' },
    ])
    await service.start()
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    const running = service.prompt('run while full access is active')
    try {
      await vi.waitFor(() => expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'hold-full')?.status).toBe('running'))
      expect(await service.setPermissionMode('workspace-write')).toBe(true)
      writeFileSync(join(root, 'release'), 'continue')
      await running
      await vi.waitFor(() => expect(service.snapshot().session.status).toBe('ready'))
      expect(service.snapshot().coding?.permissionMode).toBe('workspace-write')
      expect(existsSync(join(root, 'ran.txt'))).toBe(false)
      await service.dispose()

      const reopened = await fixture.open(root, [
        { toolCalls: [{ id: 'after-downgrade', name: 'exec_command', arguments: {
          command: 'node', args: ['write.cjs'], sandboxMode: 'danger-full-access', justification: '验证降权后仍可逐次申请当前用户权限',
        } }] },
        { text: 'done' },
      ])
      await reopened.start()
      expect(reopened.snapshot().coding?.permissionMode).toBe('workspace-write')
      const next = reopened.prompt('run after downgrade')
      try {
        await vi.waitFor(() => expect(reopened.snapshot().pending[0]?.toolCallId).toBe('after-downgrade'))
        expect(existsSync(join(root, 'ran.txt'))).toBe(false)
        reopened.decide(reopened.snapshot().pending[0]!.id, 'denied')
        await next
      } finally { await reopened.abort(); await next }
    } finally { await service.abort(); await running }
  })

  it('只读与计划模式发给模型的工具声明只含只读工具', async () => {
    for (const setup of ['read-only', 'plan'] as const) {
      const root = fixture.temp()
      const requests: unknown[] = []
      const service = await fixture.open(root, [{ text: 'done' }], { requests })
      await service.start()
      if (setup === 'read-only') expect(await service.setPermissionMode('read-only')).toBe(true)
      else expect(await service.setPlanMode(true)).toBe(true)
      expect(await service.prompt('inspect')).toBe(true)
      expect(requests.length).toBeGreaterThan(0)
      const context = (requests.at(-1) as [unknown, { messages: Array<{ role: string; toolsAdded?: { name: string }[]; toolsRemoved?: { name: string }[] }> }])[1]
      const active = new Set<string>()
      for (const system of context.messages.filter(row => row.role === 'system')) {
        for (const tool of system.toolsRemoved ?? []) active.delete(tool.name)
        for (const tool of system.toolsAdded ?? []) active.add(tool.name)
      }
      expect(active.size).toBeGreaterThan(0)
      expect(active.has('read_file')).toBe(true)
      for (const forbidden of ['write_file', 'edit_file', 'exec_command', 'update_goal']) {
        expect(active.has(forbidden)).toBe(false)
      }
      await service.dispose()
    }
  })

  it('运行中切档也写入会话记录，重开后按该会话恢复', async () => {
    const root = fixture.temp()
    const env = preferencesDir(root, {})
    const service = await fixture.open(root, [{ text: 'slow', waitForAbort: true }, { text: 'after' }], { env })
    await service.start()
    const running = service.prompt('慢轮次')
    await vi.waitFor(() => expect(service.snapshot().coding?.activeTurnId).toBeDefined())
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    expect(service.snapshot().coding!.permissionMode).toBe('danger-full-access')
    await service.abort()
    await running
    await service.dispose()

    const reopened = await fixture.open(root, undefined, { env })
    await reopened.start()
    expect(reopened.snapshot().coding!.permissionMode).toBe('danger-full-access')
    expect(reopened.snapshot().coding!.permissionSource).toBe('session')
  })
})
