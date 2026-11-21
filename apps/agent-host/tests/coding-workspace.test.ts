import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

describe('Coding 工程上下文', () => {
  it('reports a missing project directory without creating session state there', async () => {
    const root = join(fixture.temp(), 'removed-project')
    const service = await fixture.open(root)
    await service.start()

    expect(service.snapshot().session).toMatchObject({
      status: 'failed', reason: 'workspace-unavailable', error: expect.stringContaining(root),
    })
    expect(existsSync(root)).toBe(false)
  })

  it('列出文件、读取预览并在工作区搜索内容', async () => {
    const root = fixture.temp()
    mkdirSync(join(root, 'src'), { recursive: true })
    writeFileSync(join(root, 'src', 'app.js'), 'export const needle = 42\n', 'utf8')
    writeFileSync(join(root, '.ENV.synthetic'), 'needle synthetic-private-content\n', 'utf8')
    const service = await fixture.open(root, [{ text: 'ok' }])
    await service.start()
    const files = await service.listFiles()
    expect(files.some((entry) => entry.name === 'src' && entry.type === 'directory')).toBe(true)
    const preview = await service.readFile('src/app.js')
    expect(preview?.text).toContain('needle = 42')
    const search = await service.searchFiles('needle', '.')
    expect(search.matches.some((match) => match.includes('src/app.js'))).toBe(true)
    expect(search.matches.some(match => match.includes('synthetic-private-content'))).toBe(false)
    expect(files.some(entry => entry.name === '.ENV.synthetic')).toBe(false)
    await expect(service.readFile('.ENV.synthetic')).rejects.toThrow()
    await service.dispose()
  })
  it('reports staged, unstaged, and untracked changes separately', async () => {
    const root = fixture.temp()
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'base'], { cwd: root })
    writeFileSync(join(root, 'tracked.txt'), 'staged\n')
    execFileSync('git', ['add', 'tracked.txt'], { cwd: root })
    writeFileSync(join(root, 'tracked.txt'), 'unstaged\n')
    writeFileSync(join(root, 'new.txt'), 'untracked\n')
    const service = await fixture.open(root)
    await service.start()
    expect(await service.gitStatus()).toMatchObject({ state: 'available', stagedDiff: expect.stringContaining('staged'), diff: expect.stringContaining('unstaged'), untracked: expect.arrayContaining(['new.txt']), truncated: false })
    await service.dispose()
  })
})

describe('Coding 改动检查', () => {
  it('删除空目录后撤回恢复目录，用户后来创建的内容保持不变', async () => {
    const root = fixture.temp()
    for (const name of ['restore', 'conflict']) mkdirSync(join(root, name))
    const service = await fixture.open(root, [{ toolCalls: [
      { id: 'delete-restore', name: 'delete_file', arguments: { path: 'restore' } },
      { id: 'delete-conflict', name: 'delete_file', arguments: { path: 'conflict' } },
    ] }, { text: 'done' }])
    try {
      await service.start()
      await service.prompt('删除空目录')
      expect(existsSync(join(root, 'restore'))).toBe(false)
      expect(existsSync(join(root, 'conflict'))).toBe(false)
      mkdirSync(join(root, 'conflict'))
      writeFileSync(join(root, 'conflict/user.txt'), 'keep')
      const preview = await service.previewRevert()
      expect(preview.files.map(row => [row.path, row.revertible])).toEqual([['restore', true], ['conflict', false]])
      expect(await service.revertChanges(preview.revision)).toEqual({ reverted: ['restore'], conflicts: ['conflict'] })
      expect(statSync(join(root, 'restore')).isDirectory()).toBe(true)
      expect(readFileSync(join(root, 'conflict/user.txt'), 'utf8')).toBe('keep')
    } finally { await service.dispose() }
  })
  it('records actual creation and overwrite snapshots and leaves a rejected edit untouched', async () => {
    const root = fixture.temp()
    const path = 'new/deep/file.txt'
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'create', name: 'write_file', arguments: { path, content: 'created\n' } }] },
      { toolCalls: [{ id: 'overwrite', name: 'write_file', arguments: { path, content: 'overwritten\n' } }] },
      { toolCalls: [{ id: 'reject-edit', name: 'edit_file', arguments: { path, edits: [{ oldText: 'missing', newText: 'bad' }] } }] },
      { text: 'done' },
    ])
    await service.start()
    await service.prompt('create then overwrite')
    const calls = service.snapshot().coding!.toolCalls
    expect(calls.find(call => call.id === 'create')?.fileDiffs).toEqual([{ path, oldText: null, newText: 'created\n' }])
    expect(calls.find(call => call.id === 'overwrite')?.fileDiffs).toEqual([{ path, oldText: 'created\n', newText: 'overwritten\n' }])
    expect(calls.find(call => call.id === 'reject-edit')).toMatchObject({ status: 'failed' })
    expect(readFileSync(join(root, path), 'utf8')).toBe('overwritten\n')
    await service.dispose()
    const reopened = await fixture.open(root)
    await reopened.start()
    expect(reopened.snapshot().coding!.messages.flatMap(message => message.blocks).find(block => block.type === 'tool-call' && block.toolCallId === 'overwrite')).toMatchObject({ fileDiffs: [{ oldText: 'created\n', newText: 'overwritten\n' }] })
    expect(await reopened.previewRevert()).toMatchObject({ allowed: false, reason: expect.stringContaining('快照') })
  })
  it('记录本轮改动并撤回', async () => {
    const root = fixture.temp()
    mkdirSync(join(root, 'src'), { recursive: true })
    const file = join(root, 'src', 'app.js')
    writeFileSync(file, 'value = 1\n', 'utf8')
    const service = await fixture.open(root, [{
      toolCalls: [{ id: 'edit', name: 'edit_file', arguments: { path: 'src/app.js', edits: [{ oldText: 'value = 1', newText: 'value = 2' }] } }],
    }, { text: 'done' }])
    await service.start()
    expect(await service.prompt('修改文件')).toBe(true)
    expect(readFileSync(file, 'utf8')).toContain('value = 2')
    expect(service.snapshot().changedFiles).toContain('src/app.js')
    expect(service.snapshot().coding?.toolCalls[0]).toMatchObject({ fileDiffs: [{ path: 'src/app.js', oldText: 'value = 1\n', newText: 'value = 2\n' }] })
    expect(service.snapshot().coding?.messages.flatMap(message => message.blocks).find(block => block.type === 'tool-call')).toMatchObject({ fileDiffs: [{ oldText: 'value = 1\n', newText: 'value = 2\n' }] })
    const revert = await service.revertChanges((await service.previewRevert()).revision)
    expect(revert.reverted).toContain('src/app.js')
    expect(readFileSync(file, 'utf8')).toContain('value = 1')
    await service.dispose()
  })

  it('用户改动后撤回报告冲突且不覆盖', async () => {
    const root = fixture.temp()
    mkdirSync(join(root, 'src'), { recursive: true })
    const file = join(root, 'src', 'app.js')
    writeFileSync(file, 'value = 1\n', 'utf8')
    const service = await fixture.open(root, [{
      toolCalls: [{ id: 'edit', name: 'edit_file', arguments: { path: 'src/app.js', edits: [{ oldText: 'value = 1', newText: 'value = 2' }] } }],
    }, { text: 'done' }])
    await service.start()
    await service.prompt('修改文件')
    writeFileSync(file, 'value = user\n', 'utf8')
    const revert = await service.revertChanges((await service.previewRevert()).revision)
    expect(revert.conflicts).toContain('src/app.js')
    expect(readFileSync(file, 'utf8')).toContain('value = user')
    await service.dispose()
  })
})

describe('Coding Git status honesty', () => {
  it('distinguishes a non-repository from a clean repository and reports staged and untracked data', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()
    expect(await service.gitStatus()).toMatchObject({ state: 'not-repository', status: '', diff: '', stagedDiff: '', untracked: [] })
    await service.dispose()
  })

  it('does not report the service state directory as a user Git change', async () => {
    const root = fixture.temp()
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'base'], { cwd: root })
    const service = await fixture.open(root)
    await service.start()
    try {
      const view = await service.gitStatus()
      expect(view.untracked).not.toEqual(expect.arrayContaining([expect.stringContaining('.mcu-desktop')]))
      expect(view.status).not.toContain('.mcu-desktop')
      const preview = await service.previewRevert()
      expect(preview.files).toEqual([])
    } finally { await service.dispose() }
  })

  it('reads status and both diffs relative to the selected workspace without including sibling files', async () => {
    const root = fixture.temp()
    const workspace = join(root, 'work[tree]')
    const neighbor = join(root, 'workt')
    for (const path of [workspace, neighbor]) mkdirSync(path)
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root })
    git('init', '-q')
    git('config', 'core.autocrlf', 'false')
    writeFileSync(join(root, '.git', 'info', 'exclude'), '.mcu-desktop/\n')
    writeFileSync(join(workspace, 'inside.txt'), 'inside original\n')
    writeFileSync(join(neighbor, 'sibling.txt'), 'sibling original\n')
    git('add', '.')
    git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'base')
    writeFileSync(join(workspace, 'inside.txt'), 'inside staged\n')
    writeFileSync(join(neighbor, 'sibling.txt'), 'sibling staged\n')
    git('add', '.')
    writeFileSync(join(workspace, 'inside.txt'), 'inside unstaged\n')
    writeFileSync(join(neighbor, 'sibling.txt'), 'sibling unstaged\n')
    writeFileSync(join(workspace, 'inside-new.txt'), 'inside untracked\n')
    writeFileSync(join(neighbor, 'sibling-new.txt'), 'sibling untracked\n')
    const service = await fixture.open(workspace, undefined, { env: { MCU_SANDBOX_MODE: 'read-only' } })
    await service.start()
    expect(service.snapshot().coding?.permissionMode).toBe('read-only')
    const index = readFileSync(join(root, '.git', 'index'))
    const view = await service.gitStatus()
    expect(view).toMatchObject({ state: 'available', truncated: false, untracked: ['inside-new.txt'] })
    expect(view.status.trim().split(/\r?\n/u)).toEqual(['MM inside.txt', '?? inside-new.txt'])
    expect(view.diff).toContain('diff --git a/inside.txt b/inside.txt')
    expect(view.diff).toContain('+inside unstaged')
    expect(view.stagedDiff).toContain('diff --git a/inside.txt b/inside.txt')
    expect(view.stagedDiff).toContain('+inside staged')
    expect(view.diff + view.stagedDiff).not.toContain('sibling')
    expect(readFileSync(join(root, '.git', 'index'))).toEqual(index)
  })
})

it('requires current preflight revision and protects concurrent edits', async () => {
  const root = fixture.temp()
  writeFileSync(join(root, 'file.txt'), 'before\n')
  const service = await fixture.open(root, [{ toolCalls: [{ id: 'edit', name: 'edit_file', arguments: { path: 'file.txt', edits: [{ oldText: 'before', newText: 'agent' }] } }] }, { text: 'done' }])
  await service.start(); await service.prompt('change')
  const stale = await service.previewRevert()
  writeFileSync(join(root, 'file.txt'), 'user!\n')
  expect((await service.revertChanges(stale.revision)).conflicts).toContain('file.txt')
  expect(readFileSync(join(root, 'file.txt'), 'utf8')).toBe('user!\n')
  expect((await service.revertChanges(stale.revision)).code).toBe('changes/revert-unavailable')
  await service.dispose()
})

it('invalidates an in-flight revert when the session closes before mutation', async () => {
  const root = fixture.temp()
  const path = join(root, 'file.txt')
  writeFileSync(path, 'before\n')
  const service = await fixture.open(root, [{ toolCalls: [{ id: 'edit', name: 'edit_file', arguments: { path: 'file.txt', edits: [{ oldText: 'before', newText: 'agent!' }] } }] }, { text: 'done' }])
  await service.start()
  await service.prompt('change')
  const { revision } = await service.previewRevert()
  const reverting = service.revertChanges(revision)
  await service.dispose()
  expect(await reverting).toMatchObject({ reverted: [], code: 'changes/revert-unavailable' })
  expect(readFileSync(path, 'utf8')).toBe('agent!\n')
})
