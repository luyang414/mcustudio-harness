import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' })
}

/** 临时仓库统一关闭 autocrlf 并排除服务自己的 .mcu-desktop 状态目录。 */
function initRepository(root: string): void {
  git(root, 'init', '-q')
  git(root, 'config', 'core.autocrlf', 'false')
  git(root, 'config', 'user.name', 'test')
  git(root, 'config', 'user.email', 'test@example.invalid')
  writeFileSync(join(root, '.git', 'info', 'exclude'), '.mcu-desktop/\n')
  git(root, 'add', '-A')
  git(root, 'commit', '--allow-empty', '-qm', 'base')
}

const writeNodeScript = (path: string, content: string) => ({
  command: process.execPath,
  args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(path)},${JSON.stringify(content)})`],
})

describe('撤回安全：外部修改与冲突', () => {
  it('文件工具 → exec_command → 文件工具：保留首次备份并拒绝覆盖中间外部修改', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'a.txt'), 'original')
    initRepository(root)
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'tool-one', name: 'write_file', arguments: { path: 'a.txt', content: 'tool-one' } }] },
      { toolCalls: [{ id: 'external', name: 'exec_command', arguments: writeNodeScript('a.txt', 'external') }] },
      { toolCalls: [{ id: 'tool-two', name: 'write_file', arguments: { path: 'a.txt', content: 'tool-two' } }] },
      { text: 'done' },
    ])
    await service.start()
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    try {
      expect(await service.prompt('三步修改')).toBe(true)
      expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'external')).toMatchObject({ exitCode: 0 })
      expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('tool-two')
      const preview = await service.previewRevert()
      const file = preview.files.find(row => row.path === 'a.txt')
      expect(file).toMatchObject({ origin: 'file-tool', revertible: false, reason: expect.any(String) })
      expect(preview.allowed).toBe(false)
      const result = await service.revertChanges(preview.revision)
      expect(result.conflicts).toContain('a.txt')
      expect(result.reverted).not.toContain('a.txt')
      // 中间的外部写入没有被首次备份回滚覆盖；磁盘保持最后一次工具写入。
      expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('tool-two')
    } finally { await service.dispose() }
  })

  it('连续两次文件工具修改仍可撤回并恢复第一次修改前原文', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'b.txt'), 'original')
    initRepository(root)
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'first', name: 'write_file', arguments: { path: 'b.txt', content: 'one' } }] },
      { toolCalls: [{ id: 'second', name: 'write_file', arguments: { path: 'b.txt', content: 'two' } }] },
      { text: 'done' },
    ])
    await service.start()
    try {
      expect(await service.prompt('连续修改')).toBe(true)
      const preview = await service.previewRevert()
      expect(preview.files.find(row => row.path === 'b.txt')).toMatchObject({ origin: 'file-tool', revertible: true })
      const result = await service.revertChanges(preview.revision)
      expect(result.reverted).toContain('b.txt')
      expect(result.conflicts).not.toContain('b.txt')
      expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('original')
    } finally { await service.dispose() }
  })

  it('轮次内 git commit 后不再声称可撤回旧快照', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'committed.txt'), 'original')
    initRepository(root)
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'write-before-commit', name: 'write_file', arguments: { path: 'committed.txt', content: 'tool' } }] },
      { toolCalls: [{ id: 'commit-change', name: 'exec_command', arguments: { command: 'git', args: ['add', 'committed.txt'] } }] },
      { toolCalls: [{ id: 'commit-change-2', name: 'exec_command', arguments: { command: 'git', args: ['commit', '-qm', 'agent commit'] } }] },
      { text: 'done' },
    ])
    await service.start()
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    try {
      expect(await service.prompt('修改后提交')).toBe(true)
      expect(git(root, 'log', '-1', '--format=%s').trim()).toBe('agent commit')
      const preview = await service.previewRevert()
      expect(preview.allowed).toBe(false)
      expect(preview.files.find(row => row.path === 'committed.txt')).toMatchObject({ origin: 'file-tool', revertible: false })
      const result = await service.revertChanges(preview.revision)
      expect(result.reverted).toEqual([])
      expect(readFileSync(join(root, 'committed.txt'), 'utf8')).toBe('tool')
    } finally { await service.dispose() }
  })

  it('新仓库首次 commit 后也不再声称可撤回旧快照', async () => {
    const root = fixture.temp()
    git(root, 'init', '-q')
    git(root, 'config', 'user.name', 'test')
    git(root, 'config', 'user.email', 'test@example.invalid')
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'first-write', name: 'write_file', arguments: { path: 'first.txt', content: 'first' } }] },
      { toolCalls: [{ id: 'first-add', name: 'exec_command', arguments: { command: 'git', args: ['add', 'first.txt'] } }] },
      { toolCalls: [{ id: 'first-commit', name: 'exec_command', arguments: { command: 'git', args: ['commit', '-qm', 'first'] } }] },
      { text: 'done' },
    ])
    await service.start()
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    try {
      expect(await service.prompt('首次提交')).toBe(true)
      expect(git(root, 'log', '-1', '--format=%s').trim()).toBe('first')
      const preview = await service.previewRevert()
      expect(preview.allowed).toBe(false)
      expect(preview.files.find(row => row.path === 'first.txt')).toMatchObject({ origin: 'file-tool', revertible: false })
      expect((await service.revertChanges(preview.revision)).reverted).toEqual([])
      expect(readFileSync(join(root, 'first.txt'), 'utf8')).toBe('first')
    } finally { await service.dispose() }
  })

  it('失败的 edit_file 不留下备份，也不会出现在撤回清单', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'failed.txt'), 'before')
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'bad-edit', name: 'edit_file', arguments: { path: 'failed.txt', edits: [{ oldText: 'missing', newText: 'bad' }] } }] },
      { text: 'done' },
    ])
    await service.start()
    try {
      expect(await service.prompt('失败编辑')).toBe(true)
      expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'bad-edit')).toMatchObject({ status: 'failed' })
      expect(readFileSync(join(root, 'failed.txt'), 'utf8')).toBe('before')
      const preview = await service.previewRevert()
      expect(preview.files.find(row => row.path === 'failed.txt')).toBeUndefined()
      expect(preview.allowed).toBe(false)
      expect(preview.reason).toContain('快照')
    } finally { await service.dispose() }
  })

  it('预览后用户再次编辑：文件工具改动不可撤回且不覆盖用户内容', async () => {
    const root = fixture.temp()
    const file = join(root, 'later.txt')
    writeFileSync(file, 'before')
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'edit', name: 'edit_file', arguments: { path: 'later.txt', edits: [{ oldText: 'before', newText: 'agent' }] } }] },
      { text: 'done' },
    ])
    await service.start()
    try {
      expect(await service.prompt('修改')).toBe(true)
      const first = await service.previewRevert()
      expect(first.files.find(row => row.path === 'later.txt')).toMatchObject({ origin: 'file-tool', revertible: true })
      writeFileSync(file, 'user')
      const second = await service.previewRevert()
      expect(second.files.find(row => row.path === 'later.txt')).toMatchObject({ origin: 'file-tool', revertible: false })
      const result = await service.revertChanges(second.revision)
      expect(result.conflicts).toContain('later.txt')
      expect(readFileSync(file, 'utf8')).toBe('user')
    } finally { await service.dispose() }
  })
})

describe('改动来源清单：turn-change / preexisting / 非 Git', () => {
  it('exec_command 生成的新文件标记为 turn-change 且不可撤回', async () => {
    const root = fixture.temp()
    initRepository(root)
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'generate', name: 'exec_command', arguments: writeNodeScript('generated.txt', 'generated') }] },
      { text: 'done' },
    ])
    await service.start()
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    try {
      expect(await service.prompt('生成文件')).toBe(true)
      const preview = await service.previewRevert()
      expect(preview.scan).toMatchObject({ state: 'complete' })
      expect(preview.files.find(row => row.path === 'generated.txt')).toMatchObject({
        origin: 'turn-change', revertible: false, reason: expect.stringContaining('来源不明'),
      })
      const result = await service.revertChanges(preview.revision)
      expect(result.reverted).toEqual([])
      expect(existsSync(join(root, 'generated.txt'))).toBe(true)
    } finally { await service.dispose() }
  })

  it('轮次开始前已有暂存改动标记为 preexisting，撤回不触碰且 stagedDiff 保留', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'tracked.txt'), 'base')
    initRepository(root)
    writeFileSync(join(root, 'tracked.txt'), 'staged')
    git(root, 'add', 'tracked.txt')
    const service = await fixture.open(root, [{ text: '只看不改' }])
    await service.start()
    try {
      expect(await service.prompt('检查暂存改动')).toBe(true)
      const before = await service.gitStatus()
      expect(before.stagedDiff).toContain('+staged')
      const preview = await service.previewRevert()
      expect(preview.scan).toMatchObject({ state: 'complete' })
      const file = preview.files.find(row => row.path === 'tracked.txt')
      expect(file).toMatchObject({ origin: 'preexisting', revertible: false, reason: expect.stringContaining('轮次开始前') })
      const result = await service.revertChanges(preview.revision)
      expect(result.reverted).toEqual([])
      expect(result.conflicts).not.toContain('tracked.txt')
      expect(readFileSync(join(root, 'tracked.txt'), 'utf8')).toBe('staged')
      expect((await service.gitStatus()).stagedDiff).toContain('+staged')
    } finally { await service.dispose() }
  })

  it('回合结束后用户新建的文件不应被归为 turn-change', async () => {
    const root = fixture.temp()
    initRepository(root)
    const service = await fixture.open(root, [{ text: '只回答' }])
    await service.start()
    try {
      expect(await service.prompt('不要写文件')).toBe(true)
      writeFileSync(join(root, 'manual-after-turn.txt'), 'user')
      const preview = await service.previewRevert()
      expect(preview.files.find(row => row.path === 'manual-after-turn.txt')).toBeUndefined()
      expect((await service.gitStatus()).untracked).toContain('manual-after-turn.txt')
    } finally { await service.dispose() }
  })

  it('尚未开始任何轮次时，已有 Git 改动归为 preexisting 而不是 turn-change', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'pre.txt'), 'base')
    initRepository(root)
    writeFileSync(join(root, 'pre.txt'), 'changed-before')
    const service = await fixture.open(root)
    await service.start()
    try {
      const preview = await service.previewRevert()
      expect(preview.files.find(row => row.path === 'pre.txt')).toMatchObject({ origin: 'preexisting', revertible: false })
    } finally { await service.dispose() }
  })

  it('工作区是仓库子目录时按 rev-parse --show-prefix 剥前缀，不产生重复路径', async () => {
    const root = fixture.temp()
    const workspace = join(root, 'work')
    mkdirSync(workspace)
    writeFileSync(join(workspace, 'inside.txt'), 'original')
    initRepository(root)
    const service = await fixture.open(workspace, [
      { toolCalls: [{ id: 'edit', name: 'edit_file', arguments: { path: 'inside.txt', edits: [{ oldText: 'original', newText: 'changed' }] } }] },
      { text: 'done' },
    ])
    await service.start()
    try {
      expect(await service.prompt('子目录修改')).toBe(true)
      const preview = await service.previewRevert()
      expect(preview.scan).toMatchObject({ state: 'complete' })
      expect(preview.files.map(row => row.path)).toEqual(['inside.txt'])
      expect(preview.files[0]).toMatchObject({ origin: 'file-tool', revertible: true })
      const result = await service.revertChanges(preview.revision)
      expect(result.reverted).toEqual(['inside.txt'])
      expect(readFileSync(join(workspace, 'inside.txt'), 'utf8')).toBe('original')
    } finally { await service.dispose() }
  })

  it('非 Git 工作区 scan 为 unavailable 且带 message，文件工具路径仍按 file-tool 处理', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'create', name: 'write_file', arguments: { path: 'plain.txt', content: 'plain' } }] },
      { text: 'done' },
    ])
    await service.start()
    try {
      expect(await service.prompt('非 Git 修改')).toBe(true)
      const preview = await service.previewRevert()
      expect(preview.scan).toMatchObject({ state: 'unavailable', message: expect.any(String) })
      expect(preview.files.find(row => row.path === 'plain.txt')).toMatchObject({ origin: 'file-tool', revertible: true })
      const result = await service.revertChanges(preview.revision)
      expect(result.reverted).toEqual(['plain.txt'])
      expect(existsSync(join(root, 'plain.txt'))).toBe(false)
    } finally { await service.dispose() }
  })

  it('文件工具修改轮次开始前已改动的文件：preexisting:true，撤回恢复轮次开始前内容', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'dirty.txt'), 'base')
    initRepository(root)
    writeFileSync(join(root, 'dirty.txt'), 'user-before')
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'edit', name: 'edit_file', arguments: { path: 'dirty.txt', edits: [{ oldText: 'user-before', newText: 'tool' }] } }] },
      { text: 'done' },
    ])
    await service.start()
    try {
      expect(await service.prompt('修改已有改动')).toBe(true)
      const preview = await service.previewRevert()
      expect(preview.files.find(row => row.path === 'dirty.txt')).toMatchObject({
        origin: 'file-tool', preexisting: true, revertible: true,
      })
      const result = await service.revertChanges(preview.revision)
      expect(result.reverted).toContain('dirty.txt')
      expect(readFileSync(join(root, 'dirty.txt'), 'utf8')).toBe('user-before')
    } finally { await service.dispose() }
  })
})

describe('运行中预览', () => {
  it('模型运行期间 previewRevert 不被整个回合的结束等待挂住', async () => {
    const root = fixture.temp()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const service = await fixture.open(root, [{ text: '思考中', waitBeforeFinish: gate }, { text: 'done' }])
    await service.start()
    try {
      const running = service.prompt('慢响应')
      await expect.poll(() => service.snapshot().runState).toBe('running')
      const result = await Promise.race([
        service.previewRevert(),
        new Promise<'timeout'>(resolve => setTimeout(() => resolve('timeout'), 800)),
      ])
      expect(result).not.toBe('timeout')
      release()
      expect(await running).toBe(true)
    } finally { await service.dispose() }
  })
})

describe('等待基线期间的停止', () => {
  it('停止请求使尚未启动的提交失效，模型不执行', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'write', name: 'write_file', arguments: { path: 'never.txt', content: 'bad' } }] },
      { text: 'done' },
    ])
    await service.start()
    try {
      const started = service.prompt('不要执行')
      expect(await service.abort()).toBe(true)
      expect(await started).toBe(false)
      expect(existsSync(join(root, 'never.txt'))).toBe(false)
      expect(service.snapshot().coding?.activeTurnId).toBeUndefined()
    } finally { await service.dispose() }
  })
})

describe('移动与路径类型变化', () => {
  it('连续移动 a→b→c 时恢复整个移动组，c 不能残留原 a 内容', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'a.txt'), 'original-a')
    initRepository(root)
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'move-ab', name: 'move_file', arguments: { from: 'a.txt', to: 'b.txt' } }] },
      { toolCalls: [{ id: 'move-bc', name: 'move_file', arguments: { from: 'b.txt', to: 'c.txt' } }] },
      { text: 'done' },
    ])
    await service.start()
    try {
      expect(await service.prompt('连续移动')).toBe(true)
      expect(readFileSync(join(root, 'c.txt'), 'utf8')).toBe('original-a')
      const preview = await service.previewRevert()
      expect(preview.files.filter(row => row.origin === 'file-tool').map(row => row.path).sort()).toEqual(['a.txt', 'b.txt', 'c.txt'])
      const result = await service.revertChanges(preview.revision)
      expect(result.conflicts).toEqual([])
      expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('original-a')
      expect(existsSync(join(root, 'b.txt'))).toBe(false)
      expect(existsSync(join(root, 'c.txt'))).toBe(false)
    } finally { await service.dispose() }
  })

  it('两个源移动到同一目标时不自动撤回，避免丢失源内容', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'a.txt'), 'original-a')
    writeFileSync(join(root, 'c.txt'), 'original-c')
    initRepository(root)
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'move-ab', name: 'move_file', arguments: { from: 'a.txt', to: 'b.txt' } }] },
      { toolCalls: [{ id: 'move-cb', name: 'move_file', arguments: { from: 'c.txt', to: 'b.txt' } }] },
      { text: 'done' },
    ])
    await service.start()
    try {
      expect(await service.prompt('两个源覆盖同一目标')).toBe(true)
      expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('original-c')
      const preview = await service.previewRevert()
      expect(preview.allowed).toBe(false)
      const result = await service.revertChanges(preview.revision)
      expect(result.reverted).toEqual([])
      expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('original-c')
    } finally { await service.dispose() }
  })

  it('移动后用户重建源路径时，目标也不能单独撤回', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'source.txt'), 'original')
    initRepository(root)
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'move', name: 'move_file', arguments: { from: 'source.txt', to: 'destination.txt' } }] },
      { text: 'done' },
    ])
    await service.start()
    try {
      expect(await service.prompt('移动文件')).toBe(true)
      expect(readFileSync(join(root, 'destination.txt'), 'utf8')).toBe('original')
      writeFileSync(join(root, 'source.txt'), 'user-recreated')
      const preview = await service.previewRevert()
      expect(preview.files.find(row => row.path === 'source.txt')).toMatchObject({ origin: 'file-tool', revertible: false })
      expect(preview.files.find(row => row.path === 'destination.txt')).toMatchObject({ origin: 'file-tool', revertible: false })
      expect(preview.allowed).toBe(false)
      const result = await service.revertChanges(preview.revision)
      expect(result.reverted).toEqual([])
      expect(readFileSync(join(root, 'source.txt'), 'utf8')).toBe('user-recreated')
      expect(readFileSync(join(root, 'destination.txt'), 'utf8')).toBe('original')
    } finally { await service.dispose() }
  })

  it('Git 仓库中新工具文件（??）仍可撤回', async () => {
    const root = fixture.temp()
    initRepository(root)
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'create', name: 'write_file', arguments: { path: 'created.txt', content: 'created' } }] },
      { text: 'done' },
    ])
    await service.start()
    try {
      expect(await service.prompt('创建文件')).toBe(true)
      const preview = await service.previewRevert()
      expect(preview.files.find(row => row.path === 'created.txt')).toMatchObject({ origin: 'file-tool', revertible: true })
      expect((await service.revertChanges(preview.revision)).reverted).toContain('created.txt')
      expect(existsSync(join(root, 'created.txt'))).toBe(false)
    } finally { await service.dispose() }
  })

  it('源路径冲突时移动目标也不能单独撤回，避免删除目标内容', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'a.txt'), 'original')
    initRepository(root)
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'tool-one', name: 'write_file', arguments: { path: 'a.txt', content: 'tool-one' } }] },
      { toolCalls: [{ id: 'external', name: 'exec_command', arguments: writeNodeScript('a.txt', 'external') }] },
      { toolCalls: [{ id: 'move', name: 'move_file', arguments: { from: 'a.txt', to: 'b.txt' } }] },
      { text: 'done' },
    ])
    await service.start()
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    try {
      expect(await service.prompt('移动冲突文件')).toBe(true)
      const preview = await service.previewRevert()
      expect(preview.files.find(row => row.path === 'a.txt')).toMatchObject({ origin: 'file-tool', revertible: false })
      expect(preview.files.find(row => row.path === 'b.txt')).toMatchObject({ origin: 'file-tool', revertible: false })
      expect(preview.allowed).toBe(false)
      const result = await service.revertChanges(preview.revision)
      expect(result.reverted).toEqual([])
      expect(existsSync(join(root, 'a.txt'))).toBe(false)
      expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('external')
    } finally { await service.dispose() }
  })

  it('已有暂存改动再次 git add 时仍通过索引对象识别并禁止撤回', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'staged-twice.txt'), 'base')
    initRepository(root)
    writeFileSync(join(root, 'staged-twice.txt'), 'first-staged')
    git(root, 'add', 'staged-twice.txt')
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'edit', name: 'edit_file', arguments: { path: 'staged-twice.txt', edits: [{ oldText: 'first-staged', newText: 'agent' }] } }] },
      { toolCalls: [{ id: 'stage', name: 'exec_command', arguments: { command: 'git', args: ['add', 'staged-twice.txt'] } }] },
      { text: 'done' },
    ])
    await service.start()
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    try {
      expect(await service.prompt('再次暂存')).toBe(true)
      const preview = await service.previewRevert()
      expect(preview.files.find(row => row.path === 'staged-twice.txt')).toMatchObject({
        origin: 'file-tool', revertible: false, reason: expect.stringContaining('暂存'),
      })
      const result = await service.revertChanges(preview.revision)
      expect(result.reverted).not.toContain('staged-twice.txt')
      expect(readFileSync(join(root, 'staged-twice.txt'), 'utf8')).toBe('agent')
      expect((await service.gitStatus()).stagedDiff).toContain('+agent')
    } finally { await service.dispose() }
  })

  it('文件工具改动被命令加入暂存区后不可自动撤回，暂存内容保留', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'staged.txt'), 'base')
    initRepository(root)
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'edit', name: 'edit_file', arguments: { path: 'staged.txt', edits: [{ oldText: 'base', newText: 'agent' }] } }] },
      { toolCalls: [{ id: 'stage', name: 'exec_command', arguments: { command: 'git', args: ['add', 'staged.txt'] } }] },
      { text: 'done' },
    ])
    await service.start()
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    try {
      expect(await service.prompt('编辑后暂存')).toBe(true)
      const preview = await service.previewRevert()
      expect(preview.files.find(row => row.path === 'staged.txt')).toMatchObject({
        origin: 'file-tool', revertible: false, reason: expect.stringContaining('暂存'),
      })
      expect((await service.gitStatus()).stagedDiff).toContain('+agent')
      const result = await service.revertChanges(preview.revision)
      expect(result.reverted).not.toContain('staged.txt')
      expect(readFileSync(join(root, 'staged.txt'), 'utf8')).toBe('agent')
      expect((await service.gitStatus()).stagedDiff).toContain('+agent')
    } finally { await service.dispose() }
  })

  it('空目录删除后又写成文件时，预览不声称可恢复目录', async () => {
    const root = fixture.temp()
    mkdirSync(join(root, 'dir'))
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'delete', name: 'delete_file', arguments: { path: 'dir' } }] },
      { toolCalls: [{ id: 'write', name: 'write_file', arguments: { path: 'dir', content: 'file' } }] },
      { text: 'done' },
    ])
    await service.start()
    try {
      expect(await service.prompt('目录变文件')).toBe(true)
      const preview = await service.previewRevert()
      expect(preview.files.find(row => row.path === 'dir')).toMatchObject({ origin: 'file-tool', revertible: false })
      expect(preview.allowed).toBe(false)
      const result = await service.revertChanges(preview.revision)
      expect(result.reverted).toEqual([])
      expect(readFileSync(join(root, 'dir'), 'utf8')).toBe('file')
    } finally { await service.dispose() }
  })
})

describe('仓库子目录', () => {
  it('工作区为仓库子目录时仍识别本轮暂存变化并禁止撤回', async () => {
    const repo = fixture.temp()
    const root = join(repo, 'work')
    mkdirSync(root)
    writeFileSync(join(root, 'sub.txt'), 'base')
    initRepository(repo)
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'edit', name: 'edit_file', arguments: { path: 'sub.txt', edits: [{ oldText: 'base', newText: 'agent' }] } }] },
      { toolCalls: [{ id: 'stage', name: 'exec_command', arguments: { command: 'git', args: ['add', 'sub.txt'] } }] },
      { text: 'done' },
    ])
    await service.start()
    expect(await service.setPermissionMode('danger-full-access')).toBe(true)
    try {
      expect(await service.prompt('子目录中暂存')).toBe(true)
      const preview = await service.previewRevert()
      expect(preview.files.find(row => row.path === 'sub.txt')).toMatchObject({
        origin: 'file-tool', revertible: false, reason: expect.stringContaining('暂存'),
      })
      const result = await service.revertChanges(preview.revision)
      expect(result.reverted).not.toContain('sub.txt')
      expect(readFileSync(join(root, 'sub.txt'), 'utf8')).toBe('agent')
      expect((await service.gitStatus()).stagedDiff).toContain('+agent')
    } finally { await service.dispose() }
  })
})

describe('撤回后保留轮次基线', () => {
  it('只撤回文件工具路径后，轮次开始前已有改动仍标记为 preexisting', async () => {
    const root = fixture.temp()
    writeFileSync(join(root, 'tracked.txt'), 'base')
    initRepository(root)
    writeFileSync(join(root, 'tracked.txt'), 'staged')
    git(root, 'add', 'tracked.txt')
    writeFileSync(join(root, 'agent.txt'), 'before')
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'edit', name: 'edit_file', arguments: { path: 'agent.txt', edits: [{ oldText: 'before', newText: 'agent' }] } }] },
      { text: 'done' },
    ])
    await service.start()
    try {
      expect(await service.prompt('修改一个文件')).toBe(true)
      const first = await service.previewRevert()
      expect(first.files.find(row => row.path === 'tracked.txt')).toMatchObject({ origin: 'preexisting' })
      const result = await service.revertChanges(first.revision)
      expect(result.reverted).toContain('agent.txt')
      const second = await service.previewRevert()
      expect(second.files.find(row => row.path === 'tracked.txt')).toMatchObject({ origin: 'preexisting' })
      expect(second.scan).toMatchObject({ state: 'complete' })
    } finally { await service.dispose() }
  })
})
