import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { readProjectResourceGrants } from '@mcustudio/workspace-fs'
import { createVendorWorkspace, vendorWorkspaceParent } from '../src/vendor-workspace-creation.js'
import { bundledVendorWorkspacePin, vendorWorkspaceResource, vendorWorkspaceSkills, vendorWorkspaceSkillReferences } from '../src/vendor-workspace-snapshot.js'

const disk = vi.hoisted(() => ({ blockedPath: undefined as string | undefined }))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    writeFileSync(...args: Parameters<typeof fs.writeFileSync>) {
      if (disk.blockedPath !== undefined && typeof args[0] === 'string'
        && args[0].includes('.mcu-vendor-') && args[0].endsWith(disk.blockedPath)) {
        throw Object.assign(new Error('模拟磁盘空间不足'), { code: 'ENOSPC' })
      }
      fs.writeFileSync(...args)
    },
  }
})

const snapshotRoot = fileURLToPath(new URL(`../resources/${vendorWorkspaceResource}/`, import.meta.url))
const roots: string[] = []
afterEach(() => {
  disk.blockedPath = undefined
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mcu-vendor-test-'))
  roots.push(root)
  const path = join(root, 'parent')
  mkdirSync(path)
  const parent = vendorWorkspaceParent(path)
  const target = join(parent.path, 'sample-vendor')
  const request = { vendorId: 'sample-vendor', name: '测试厂商', parentDirectory: parent.path }
  const options = { parent, snapshotRoot, assertAllowed: vi.fn() }
  return { root, path: parent.path, target, request, options }
}

it('creates a standalone Git repo inside a parent repo, preserving the example and snapshot provenance', async () => {
  const { root, path, target, request, options } = fixture()
  mkdirSync(join(path, '.git'))
  const preferenceRoot = join(root, 'preferences')
  const receipt = await createVendorWorkspace(request, { ...options, preferenceRoot })
  expect(receipt).toEqual({ projectRoot: target, source: bundledVendorWorkspacePin, git: { status: 'initialized' } })
  expect(existsSync(join(target, '.git', 'HEAD'))).toBe(true)
  for (const file of ['.gitignore', 'workspace-template.json']) {
    expect(readFileSync(join(target, file))).toEqual(readFileSync(join(snapshotRoot, file)))
  }
  expect(JSON.parse(readFileSync(join(target, 'vendor.json'), 'utf8'))).toMatchObject({ vendor: request.vendorId, name: request.name })
  expect(JSON.parse(readFileSync(join(target, 'vendors', request.vendorId, 'project-generate', 'template.json'), 'utf8')))
    .toMatchObject({ vendor: request.vendorId, templateId: request.vendorId, supports: [] })
  expect(existsSync(join(target, 'vendors', 'vendor'))).toBe(false)
  expect(existsSync(join(target, 'docs', 'vendor-production.md'))).toBe(true)
  const guidance = '.agents/skills/produce-mcu-knowledge/SKILL.md'
  expect(readFileSync(join(target, 'AGENTS.md'), 'utf8')).toContain(guidance)
  expect(readFileSync(join(target, 'CLAUDE.md'), 'utf8')).toContain('@AGENTS.md')
  expect(readFileSync(join(target, guidance), 'utf8')).toContain('系列基础包')
  for (const resource of [...vendorWorkspaceSkills, ...vendorWorkspaceSkillReferences]) {
    expect(readFileSync(join(target, resource))).toEqual(readFileSync(join(snapshotRoot, resource)))
    expect(readProjectResourceGrants(target, preferenceRoot)).toContainEqual({
      path: resource, sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
    })
  }
  const referencePath = 'references/peripherals'
  const referenceIndex = JSON.parse(readFileSync(join(target, referencePath, 'index.json'), 'utf8'))
  expect(referenceIndex.peripherals).toContainEqual(expect.objectContaining({
    ipType: 'USART',
    versions: [
      expect.objectContaining({ version: '1.0' }),
      expect.objectContaining({ version: '3.0' }),
      expect.objectContaining({ version: '4.0' }),
    ],
  }))
  expect(readFileSync(join(target, `${referencePath}/USART/4.0/parameters.json`)))
    .toEqual(readFileSync(join(snapshotRoot, `${referencePath}/USART/4.0/parameters.json`)))
  expect(readFileSync(join(target, '.agents/skills/produce-mcu-peripheral/SKILL.md'), 'utf8')).toContain(referencePath)
  expect(existsSync(join(target, 'knowledge'))).toBe(false)
  const example = spawnSync(process.execPath, ['examples/minimal-series/verify.mjs'], { cwd: target, encoding: 'utf8' })
  expect(example.status, example.stderr).toBe(0)
  expect(example.stdout).toContain('USART1_TX')
  expect(example.stdout).toContain('0.0.3-foundation-example.zip')
  expect(readdirSync(path).sort()).toEqual(['.git', request.vendorId])
})

it.each(['../other', 'com1', 'nul', 'Vendor', 'test--brand'])('rejects an invalid vendor ID %s', async (vendorId) => {
  const { path, request, options } = fixture()
  await expect(createVendorWorkspace({ ...request, vendorId }, options)).rejects.toThrow('厂商 ID 无效')
  expect(readdirSync(path)).toEqual([])
})

it('requires the selected parent and refuses an existing target even with different casing', async () => {
  const { path, request, options } = fixture()
  await expect(createVendorWorkspace({ ...request, parentDirectory: join(path, 'other') }, options)).rejects.toThrow('目录选择器')
  mkdirSync(join(path, 'SAMPLE-VENDOR'))
  await expect(createVendorWorkspace(request, options)).rejects.toThrow('目标已存在')
  expect(readdirSync(path)).toEqual(['SAMPLE-VENDOR'])
})

it('refuses a replaced parent without touching either directory', async () => {
  const { path, request, options, root } = fixture()
  const moved = join(root, 'old-parent')
  renameSync(path, moved)
  mkdirSync(path)
  await expect(createVendorWorkspace(request, options)).rejects.toThrow('父目录已变化')
  expect(readdirSync(path)).toEqual([])
  expect(readdirSync(moved)).toEqual([])
})

it.each([
  ['ENOENT', 'unavailable'], ['ETIMEDOUT', 'failed'], ['EACCES', 'failed'],
] as const)('creates an openable workspace when Git fails with %s', async (code, status) => {
  const { target, request, options } = fixture()
  const receipt = await createVendorWorkspace(request, { ...options, async init(stage) {
    mkdirSync(join(stage, '.git'))
    throw Object.assign(new Error(code), { code })
  } })
  expect(receipt.git).toMatchObject({ status, message: expect.any(String) })
  expect(existsSync(join(target, '.git'))).toBe(false)
  expect(existsSync(join(target, 'README.md'))).toBe(true)
})

it('publishes once when two creations race', async () => {
  const { path, target, request, options } = fixture()
  const init = async (stage: string) => { mkdirSync(join(stage, '.git')) }
  const results = await Promise.allSettled([
    createVendorWorkspace(request, { ...options, init }),
    createVendorWorkspace(request, { ...options, init }),
  ])
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
  expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ message: expect.stringContaining('目标已存在') }) })
  expect(existsSync(join(target, 'README.md'))).toBe(true)
  expect(readdirSync(path)).toEqual([request.vendorId])
})

it('cleans an interrupted publication and permits retry', async () => {
  const { path, request, options, target } = fixture()
  await expect(createVendorWorkspace(request, { ...options, async init(stage) {
    symlinkSync(path, join(stage, 'zz-unexpected'), process.platform === 'win32' ? 'junction' : 'dir')
  } })).rejects.toThrow('发布厂商仓失败')
  expect(readdirSync(path)).toEqual([])
  const receipt = await createVendorWorkspace(request, options)
  expect(receipt.projectRoot).toBe(target)
})

it('removes a partial stage after a disk write error', async () => {
  const { path, request, options } = fixture()
  disk.blockedPath = 'workspace-template.json'
  await expect(createVendorWorkspace(request, options)).rejects.toThrow(/写入暂存目录失败.*磁盘空间不足/u)
  expect(readdirSync(path)).toEqual([])
})

it('checks the main process authorization again before publishing', async () => {
  const { path, request, options } = fixture()
  options.assertAllowed.mockImplementationOnce(() => {}).mockImplementationOnce(() => { throw new Error('权限变化') })
  await expect(createVendorWorkspace(request, { ...options, async init(stage) {
    writeFileSync(join(stage, 'git-result'), 'completed')
  } })).rejects.toThrow('权限变化')
  expect(readdirSync(path)).toEqual([])
})
