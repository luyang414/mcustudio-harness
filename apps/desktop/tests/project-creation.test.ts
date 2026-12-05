import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { ProjectCreationRequest } from '@mcustudio/desktop-protocol'
import {
  ProjectCreationService,
  readProjectCreationReceipt,
  type CreationKnowledgeResource,
  type CreationTemplateResource,
  type ProjectCreationConfigWriter,
  type ProjectCreationResources,
} from '../src/project-creation.ts'

const roots: string[] = []
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'project-creation-'))
  roots.push(root)
  return root
}

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const planHash = `sha256:${'a'.repeat(64)}`
const fingerprint = `sha256:${'b'.repeat(64)}`
const template = {
  pin: { templateId: 'fixture-vendor', version: '0.1.0', contentFingerprint: fingerprint },
  title: '测试厂商模板',
  skillName: 'mcu-project-fixture-vendor',
  vendor: 'puya',
  directory: temp(),
  supports: [{ series: 'PY32F072E', part: 'PY32F072R1BT7-E', packageName: 'LQFP64',
    sdkVersion: '1.1.2', library: 'HAL', toolchain: 'MDK-ARM' }],
  generatorManifest: {
    content_fingerprint: fingerprint,
    generator: {
      runtime: 'node', entry: 'project-generate.mjs', protocol: 'project-generate/1', engineVersion: '0.1.0',
      entrySha256: `sha256:${hash('generator')}`, profiles: ['PY32F072E'], data: 'references/knowledge',
    },
  },
} as unknown as CreationTemplateResource
const sdkRoot = temp()
const knowledgePin = { skillId: 'kb-mcu-puya-py32f072e', version: '0.1.23', contentFingerprint: `sha256:${'c'.repeat(64)}` }
const knowledge = (): CreationKnowledgeResource & { installs: number } => ({
  pin: knowledgePin,
  preview: {
    ...knowledgePin, title: 'PY32F072E 知识包', license: 'Vendor terms', distribution: 'local_only',
    contents: { documents: [], sdk: { version: '1.1.2', root: 'sdk' }, devicePacks: [] },
  },
  sdk: { version: '1.1.2', root: sdkRoot },
  directory: sdkRoot,
  vendor: 'puya',
  target: { kind: 'mcu-series', series: 'PY32F072E', parts: ['PY32F072R1BT7-E'] },
  installs: 0,
  install() { this.installs += 1 },
})
const request = (parent: string, name = 'demo'): ProjectCreationRequest => ({
  parentDirectory: parent, projectName: name, template: template.pin, knowledge: knowledgePin,
  part: 'PY32F072R1BT7-E', package: 'LQFP64', library: 'HAL', toolchain: 'MDK-ARM',
})

function fakeGenerator(options: {
  onPlan?: (request: { projectRoot: string }) => void
  onCreate?: (request: { projectRoot: string }) => void
  verifyStatus?: string
  rules?: { readonly planned: string; readonly actual: string }
} = {}) {
  const descriptor = (projectRoot: string) => ({
    schemaVersion: 1,
    hardware: { part: 'PY32F072R1BT7-E', packageName: 'LQFP64' },
    projectRoot,
  })
  return {
    plan: async (_directory: string, _manifest: unknown, requestSpec: { projectRoot: string }) => {
      options.onPlan?.(requestSpec)
      return {
        status: 'ok', projectRoot: requestSpec.projectRoot, planHash,
        projectDescriptor: descriptor(requestSpec.projectRoot),
        files: [{ path: 'Core/main.c' }, ...(options.rules === undefined ? [] : [{ target: 'AGENTS.md', kind: 'file' }])],
        inputs: options.rules === undefined ? [] : [{ target: 'AGENTS.md', sha256: `sha256:${hash(options.rules.planned)}` }],
        warnings: ['fixture warning'],
      }
    },
    create: async (_directory: string, _manifest: unknown, input: { request: { projectRoot: string } }) => {
      options.onCreate?.(input.request)
      mkdirSync(join(input.request.projectRoot, 'Core'), { recursive: true })
      writeFileSync(join(input.request.projectRoot, 'Core', 'main.c'), 'int main(void) { return 0; }\n')
      if (options.rules !== undefined) writeFileSync(join(input.request.projectRoot, 'AGENTS.md'), options.rules.actual)
      return {
        status: 'ok', projectRoot: input.request.projectRoot, planHash,
        projectDescriptor: descriptor(input.request.projectRoot),
        files: [{ path: 'Core/main.c' }, ...(options.rules === undefined ? [] : [{ path: 'AGENTS.md' }])],
      }
    },
    verify: async (_directory: string, _manifest: unknown, input: { projectRoot: string }) => ({
      status: options.verifyStatus ?? 'ok', projectRoot: input.projectRoot, planHash,
    }),
  } as never
}

function fakeConfig(): ProjectCreationConfigWriter & { published: number; references: number; reconciled: number } {
  return {
    published: 0, references: 0, reconciled: 0,
    publish({ projectRoot, config, assertCurrent }) {
      assertCurrent()
      writeFileSync(join(projectRoot, 'mcustudio.json'), JSON.stringify(config, null, 2))
      this.published += 1
    },
    registerReference() { this.references += 1 },
    reconcileReference() { this.reconciled += 1 },
  }
}

function setup(options: {
  generator?: ReturnType<typeof fakeGenerator>
  knowledge?: CreationKnowledgeResource
  config?: ProjectCreationConfigWriter
  preferenceDirectory?: string
  now?: () => number
  runGitInit?: (projectRoot: string) => Promise<void>
} = {}) {
  const calls = { verify: 0 }
  const resources: ProjectCreationResources = {
    resolveTemplate: () => template,
    prepareKnowledge: async () => options.knowledge ?? knowledge(),
    verifyTemplate: () => { calls.verify += 1 },
  }
  const config = options.config ?? fakeConfig()
  const service = new ProjectCreationService({
    resources, config, generator: (options.generator ?? fakeGenerator()) as never,
    ...(options.preferenceDirectory === undefined ? {} : { preferenceDirectory: options.preferenceDirectory }),
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.runGitInit === undefined ? {} : { runGitInit: options.runGitInit }),
  })
  return { service, config: config as ProjectCreationConfigWriter & { published?: number; references?: number; reconciled?: number }, calls }
}

describe('Main 工程创建服务', () => {
  it.each(['matching', 'modified', 'failed verification', 'unwritable grants'] as const)(
    'handles project rules from a %s creation', async variant => {
      const parent = temp()
      const preferenceDirectory = temp()
      const grants = join(preferenceDirectory, 'project-resource-grants.json')
      if (variant === 'unwritable grants') mkdirSync(grants)
      const rules = { planned: 'initial rules', actual: variant === 'modified' ? 'unexpected rules' : 'initial rules' }
      const generator = fakeGenerator({ rules, ...(variant === 'failed verification' ? { verifyStatus: 'failed' } : {}) })
      const { service } = setup({ generator, preferenceDirectory })
      const context = { windowId: 3, frameId: 1 }
      const preview = await service.preview(request(parent), context)
      if (preview.status !== 'ok') throw new Error(preview.message)
      const result = await service.create(preview.preview.previewId, context)
      if (variant === 'failed verification') {
        expect(result).toMatchObject({ status: 'failed', stage: 'verify' })
        expect(existsSync(grants)).toBe(false)
        return
      }
      if (result.status !== 'ok') throw new Error(result.message)
      expect(existsSync(join(result.receipt.projectRoot, 'mcustudio.json'))).toBe(true)
      if (variant === 'matching') {
        expect(JSON.parse(readFileSync(grants, 'utf8')).workspaces[0].files).toEqual([{ path: 'AGENTS.md' }])
      } else {
        expect(result.warnings).toEqual(expect.arrayContaining([expect.stringContaining('AGENTS.md 授权未登记')]))
        if (variant === 'modified') expect(existsSync(grants)).toBe(false)
        if (variant === 'unwritable grants') {
          expect(result.canRetryProjectRules).toBe(true)
          rmdirSync(grants)
          expect(await service.create(preview.preview.previewId, context)).toEqual({
            status: 'ok', receipt: result.receipt, warnings: ['fixture warning'],
          })
          expect(JSON.parse(readFileSync(grants, 'utf8')).workspaces[0].files).toEqual([{ path: 'AGENTS.md' }])
        }
      }
    },
  )

  it('规则登记重试绑定原窗口，确认过期后保留工程并结束重试', async () => {
    const preferenceDirectory = temp()
    const grants = join(preferenceDirectory, 'project-resource-grants.json')
    mkdirSync(grants)
    let now = 1_000
    const onCreate = vi.fn()
    const generator = fakeGenerator({ onCreate, rules: { planned: 'initial rules', actual: 'initial rules' } })
    const { service, config } = setup({ preferenceDirectory, generator, now: () => now })
    const context = { windowId: 3, frameId: 1 }
    const preview = await service.preview(request(temp()), context)
    if (preview.status !== 'ok') throw new Error(preview.message)
    const { previewId } = preview.preview
    const created = await service.create(previewId, context)
    if (created.status !== 'ok') throw new Error(created.message)
    expect(created.canRetryProjectRules).toBe(true)
    rmdirSync(grants)

    expect(await service.create(previewId, { ...context, frameId: 2 })).toMatchObject({ status: 'preview_expired' })
    now = Date.parse(preview.preview.expiresAt)
    expect(await service.create(previewId, context)).toEqual({
      status: 'ok', receipt: created.receipt,
      warnings: ['fixture warning', '工程根 AGENTS.md 授权未登记：工程创建确认已过期。'],
    })
    expect(existsSync(grants)).toBe(false)
    expect(existsSync(join(created.receipt.projectRoot, 'mcustudio.json'))).toBe(true)
    expect(onCreate).toHaveBeenCalledTimes(1)
    expect(config.published).toBe(1)
  })

  it('preserves both root grants when different projects are created concurrently', async () => {
    const preferenceDirectory = temp()
    const parent = temp()
    const rules = { planned: 'initial rules', actual: 'initial rules' }
    const { service } = setup({ generator: fakeGenerator({ rules }), preferenceDirectory })
    const context = { windowId: 3, frameId: 1 }
    const previews = await Promise.all(['first', 'second'].map(name => service.preview(request(parent, name), context)))
    const results = await Promise.all(previews.map(preview => {
      if (preview.status !== 'ok') throw new Error(preview.message)
      return service.create(preview.preview.previewId, context)
    }))
    expect(results.map(result => result.status)).toEqual(['ok', 'ok'])
    const grants = JSON.parse(readFileSync(join(preferenceDirectory, 'project-resource-grants.json'), 'utf8'))
    expect(grants.workspaces).toEqual(expect.arrayContaining(['first', 'second'].map(name => ({ root: join(parent, name), files: [{ path: 'AGENTS.md' }] }))))
    expect(grants.workspaces).toHaveLength(2)
  })

  const gitContext = { windowId: 1, frameId: 1 }

  it('Git 初始化发生在配置落盘后，预览和重放不重复执行', async () => {
    const runGitInit = vi.fn(async (root: string) => {
      expect(readProjectCreationReceipt(root)).toMatchObject({ projectRoot: root })
      mkdirSync(join(root, '.git'))
    })
    const { service } = setup({ runGitInit })
    const preview = await service.preview({ ...request(temp()), initializeGit: true }, gitContext)
    if (preview.status !== 'ok') throw new Error(preview.message)
    expect(runGitInit).not.toHaveBeenCalled()

    const { previewId, projectRoot } = preview.preview
    const created = await service.create(previewId, gitContext)
    expect(created).toMatchObject({ status: 'ok', receipt: { projectRoot } })
    expect(existsSync(join(projectRoot, '.git'))).toBe(true)
    expect(readFileSync(join(projectRoot, '.gitignore'), 'utf8')).toContain('/build/')
    expect(await service.create(previewId, gitContext)).toEqual(created)
    expect(runGitInit).toHaveBeenCalledExactlyOnceWith(projectRoot)
  })

  it.each([false, undefined])('未选择初始化 Git（%s）时只生成工程', async initializeGit => {
    const runGitInit = vi.fn(async () => {})
    const { service } = setup({ runGitInit })
    const input = request(temp())
    const preview = await service.preview(initializeGit === undefined ? input : { ...input, initializeGit }, gitContext)
    if (preview.status !== 'ok') throw new Error(preview.message)
    expect(await service.create(preview.preview.previewId, gitContext)).toMatchObject({ status: 'ok' })
    expect(runGitInit).not.toHaveBeenCalled()
  })

  it.each(['directory', 'file'])('父仓库的 .git 是 %s 时沿用现有工作区', async marker => {
    const parent = temp()
    if (marker === 'directory') mkdirSync(join(parent, '.git'))
    else writeFileSync(join(parent, '.git'), 'gitdir: worktree-admin\n')
    const nested = join(parent, 'nested')
    mkdirSync(nested)
    const runGitInit = vi.fn(async () => {})
    const { service } = setup({ runGitInit })
    const preview = await service.preview({ ...request(nested), initializeGit: true }, gitContext)
    if (preview.status !== 'ok') throw new Error(preview.message)
    expect(await service.create(preview.preview.previewId, gitContext)).toMatchObject({ status: 'ok' })
    expect(existsSync(join(preview.preview.projectRoot, '.git'))).toBe(false)
    expect(runGitInit).not.toHaveBeenCalled()
  })

  it.each([
    [Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }), '未检测到 Git，版本管理未启用'],
    [new Error('permission denied'), 'Git 初始化失败：permission denied'],
  ])('Git 不可用时保留工程并报告原因（%s）', async (error, warning) => {
    const { service } = setup({ runGitInit: async () => { throw error } })
    const preview = await service.preview({ ...request(temp()), initializeGit: true }, gitContext)
    if (preview.status !== 'ok') throw new Error(preview.message)
    const { projectRoot, previewId } = preview.preview
    expect(await service.create(previewId, gitContext)).toMatchObject({
      status: 'ok', gitWarning: warning, warnings: expect.arrayContaining([warning]),
    })
    expect(existsSync(join(projectRoot, 'Core', 'main.c'))).toBe(true)
    expect(readProjectCreationReceipt(projectRoot)).not.toBeNull()
  })

  it('保留模板提供的 .gitignore 内容并补齐技能忽略项，取消预览时不执行 Git', async () => {
    const runGitInit = vi.fn(async () => {})
    const generator = fakeGenerator({ onCreate: ({ projectRoot }) => {
      mkdirSync(projectRoot, { recursive: true })
      writeFileSync(join(projectRoot, '.gitignore'), '/custom-output/\n')
    } })
    const { service } = setup({ generator, runGitInit })
    const input = { ...request(temp()), initializeGit: true }
    const cancelled = await service.preview(input, gitContext)
    if (cancelled.status !== 'ok') throw new Error(cancelled.message)
    expect(service.cancelPreview(cancelled.preview.previewId, gitContext)).toBe(true)
    expect(runGitInit).not.toHaveBeenCalled()

    const preview = await service.preview(input, gitContext)
    if (preview.status !== 'ok') throw new Error(preview.message)
    expect(await service.create(preview.preview.previewId, gitContext)).toMatchObject({ status: 'ok' })
    const ignore = readFileSync(join(preview.preview.projectRoot, '.gitignore'), 'utf8')
    expect(ignore).toContain('/custom-output/')
    expect(ignore).toContain('/.mcustudio/embeddedskills/state/')
    expect(ignore).toContain('/.mcustudio/embeddedskills/build/')
    expect(ignore).toContain('/.mcustudio/embeddedskills/logs/')
    expect(ignore).toContain('/.mcustudio/embeddedskills/evidence/')
    expect(ignore).toContain('/.mcustudio/embeddedskills/*.lock')
    expect(runGitInit).toHaveBeenCalledTimes(1)
  })

  it('拒绝料号与 SDK 相同但厂商不同的知识包', async () => {
    const parent = temp()
    const { service } = setup({ knowledge: { ...knowledge(), vendor: 'other-vendor' } })
    expect(await service.preview(request(parent), { windowId: 1, frameId: 1 }))
      .toMatchObject({ status: 'failed', stage: 'preview', message: expect.stringContaining('厂商') })
    expect(existsSync(join(parent, 'demo'))).toBe(false)
  })

  it('拒绝同厂商但系列不匹配的知识包，即使料号相同', async () => {
    const parent = temp()
    const resource = knowledge()
    const { service } = setup({ knowledge: { ...resource, target: { ...resource.target, series: 'OtherSeries' } } })
    expect(await service.preview(request(parent), { windowId: 1, frameId: 1 }))
      .toMatchObject({ status: 'failed', stage: 'preview', message: expect.stringContaining('组合') })
  })

  it('预览缺失目标，一次确认后生成、写配置并返回可重读回执', async () => {
    const parent = temp()
    const { service, config } = setup()
    const preview = await service.preview({ ...request(parent), buildAfterCreate: true }, { windowId: 1, frameId: 1 })
    expect(preview).toMatchObject({ status: 'ok', preview: { projectRoot: join(parent, 'demo'), sdk: { version: '1.1.2' } } })
    if (preview.status !== 'ok') throw new Error('preview failed')
    expect(existsSync(preview.preview.projectRoot)).toBe(false)
    const created = await service.create(preview.preview.previewId, { windowId: 1, frameId: 1 })
    expect(created.status).toBe('ok')
    if (created.status !== 'ok') throw new Error(created.message)
    expect(created.receipt.files).toContain('Core/main.c')
    expect(existsSync(join(parent, 'demo', 'Core', 'main.c'))).toBe(true)
    expect(config.published).toBe(1)
    expect(config.references).toBe(1)
    expect(readProjectCreationReceipt(join(parent, 'demo'))).toMatchObject({ projectRoot: join(parent, 'demo'), planHash, buildAfterCreate: true })
    expect(await service.create(preview.preview.previewId, { windowId: 1, frameId: 1 })).toEqual(created)
    expect(await service.create(preview.preview.previewId, { windowId: 1, frameId: 2 })).toMatchObject({ status: 'preview_expired' })
    expect(await service.create(preview.preview.previewId, { windowId: 1, frameId: 1, readOnly: true })).toMatchObject({ status: 'failed' })
  })

  it('桌面新建默认要求全量复制驱动', async () => {
    const planned: unknown[] = []
    const { service } = setup({ generator: fakeGenerator({ onPlan: input => planned.push(input) }) })
    await service.preview(request(temp()), { windowId: 1, frameId: 1 })
    expect(planned).toEqual([expect.objectContaining({ driverCopy: 'all' })])
  })

  it('已存在空目录可直接创建，保留目录', async () => {
    const parent = temp()
    mkdirSync(join(parent, 'demo'))
    const { service, config } = setup()
    const preview = await service.preview(request(parent), { windowId: 2, frameId: 1 })
    if (preview.status !== 'ok') throw new Error(preview.message)
    expect(preview.preview.projectRoot).toBe(join(parent, 'demo'))
    const created = await service.create(preview.preview.previewId, { windowId: 2, frameId: 1 })
    expect(created.status).toBe('ok')
    expect(existsSync(join(parent, 'demo'))).toBe(true)
    expect(config.published).toBe(1)
  })

  it('拒绝只读、非法名称、非空目标和窗口不匹配', async () => {
    const parent = temp()
    const { service } = setup()
    expect(await service.preview(request(parent), { windowId: 1, frameId: 1, readOnly: true })).toMatchObject({ status: 'failed', stage: 'preview' })
    expect(await service.preview(request(parent, '../escape'), { windowId: 1, frameId: 1 })).toMatchObject({ status: 'failed', stage: 'preview' })
    mkdirSync(join(parent, 'occupied'))
    writeFileSync(join(parent, 'occupied', 'user.txt'), 'x')
    expect(await service.preview(request(parent, 'occupied'), { windowId: 1, frameId: 1 })).toMatchObject({ status: 'failed', stage: 'preview' })
    const preview = await service.preview(request(parent), { windowId: 1, frameId: 1 })
    if (preview.status !== 'ok') throw new Error(preview.message)
    expect(await service.create(preview.preview.previewId, { windowId: 2, frameId: 1 })).toMatchObject({ status: 'preview_expired' })
  })

  it('按实际模板和知识包校验库类型与工具链，组合不兼容时不运行生成器', async () => {
    const target = request(temp())
    const ctx = { windowId: 1, frameId: 1 }
    const generator = fakeGenerator({ onPlan: () => { throw new Error('unexpected plan') } })
    const { service } = setup({ generator })
    await expect(service.preview({ ...target, toolchain: 'IAR' }, ctx)).resolves.toMatchObject({
      status: 'failed', stage: 'preview', message: expect.stringContaining('工程模板不支持'),
    })
    const pack = knowledge()
    const restricted = setup({ generator, knowledge: { ...pack, preview: {
      ...pack.preview, contents: { documents: [], devicePacks: [],
        sdk: { version: '1.1.2', root: 'sdk', libraries: ['LL'] } },
    } } })
    await expect(restricted.service.preview(target, ctx)).resolves.toMatchObject({
      status: 'failed', stage: 'preview', message: expect.stringContaining('知识包不支持'),
    })
  })

  it('过期预览不能创建，且可取消', async () => {
    const parent = temp()
    let now = 1_000
    const { service } = setup({ now: () => now })
    const preview = await service.preview(request(parent), { windowId: 1, frameId: 1 })
    if (preview.status !== 'ok') throw new Error(preview.message)
    now += 11 * 60 * 1000
    expect(await service.create(preview.preview.previewId, { windowId: 1, frameId: 1 })).toMatchObject({ status: 'preview_expired' })
    const again = await service.preview(request(parent), { windowId: 1, frameId: 1 })
    if (again.status !== 'ok') throw new Error(again.message)
    expect(service.cancelPreview(again.preview.previewId)).toBe(true)
    expect(service.cancelPreview(again.preview.previewId)).toBe(false)
  })

  it('安装失败不写配置，生成/校验/配置失败清理本次文件', async () => {
    const parent = temp()
    const brokenKnowledge = { ...knowledge(), install: () => { throw new Error('install failed') } }
    const installFailure = setup({ knowledge: brokenKnowledge })
    const preview = await installFailure.service.preview(request(parent), { windowId: 1, frameId: 1 })
    if (preview.status !== 'ok') throw new Error(preview.message)
    expect(await installFailure.service.create(preview.preview.previewId, { windowId: 1, frameId: 1 }))
      .toMatchObject({ status: 'failed', stage: 'install' })
    expect(installFailure.config.published).toBe(0)

    const parent2 = temp()
    const verifyFailure = setup({ generator: fakeGenerator({ verifyStatus: 'failed' }) })
    const verifyPreview = await verifyFailure.service.preview(request(parent2), { windowId: 1, frameId: 1 })
    if (verifyPreview.status !== 'ok') throw new Error(verifyPreview.message)
    expect(await verifyFailure.service.create(verifyPreview.preview.previewId, { windowId: 1, frameId: 1 }))
      .toMatchObject({ status: 'failed', stage: 'verify' })
    expect(existsSync(join(parent2, 'demo'))).toBe(false)
    expect(verifyFailure.config.published).toBe(0)

    const parent3 = temp()
    const failingConfig = fakeConfig()
    failingConfig.publish = () => { throw new Error('config failed') }
    const configFailure = setup({ config: failingConfig })
    const configPreview = await configFailure.service.preview(request(parent3), { windowId: 1, frameId: 1 })
    if (configPreview.status !== 'ok') throw new Error(configPreview.message)
    expect(await configFailure.service.create(configPreview.preview.previewId, { windowId: 1, frameId: 1 }))
      .toMatchObject({ status: 'failed', stage: 'config' })
    expect(existsSync(join(parent3, 'demo'))).toBe(false)
  })

  it('引用登记失败走对账并返回警告', async () => {
    const parent = temp()
    const config = fakeConfig()
    config.registerReference = () => { throw new Error('reference failed') }
    const { service } = setup({ config })
    const preview = await service.preview(request(parent), { windowId: 1, frameId: 1 })
    if (preview.status !== 'ok') throw new Error(preview.message)
    const created = await service.create(preview.preview.previewId, { windowId: 1, frameId: 1 })
    expect(created.status).toBe('ok')
    if (created.status !== 'ok') throw new Error(created.message)
    expect(created.warnings.some(warning => warning.includes('对账'))).toBe(true)
    expect(config.reconciled).toBe(1)
  })

  it('同目标并发只允许一个创建任务', async () => {
    const parent = temp()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const delayed = { ...knowledge(), install: () => gate }
    const { service } = setup({ knowledge: delayed })
    const first = await service.preview(request(parent), { windowId: 1, frameId: 1 })
    const second = await service.preview(request(parent), { windowId: 1, frameId: 1 })
    if (first.status !== 'ok' || second.status !== 'ok') throw new Error('preview failed')
    const running = service.create(first.preview.previewId, { windowId: 1, frameId: 1 })
    await Promise.resolve()
    expect(await service.create(first.preview.previewId, { windowId: 2, frameId: 1 }))
      .toMatchObject({ status: 'preview_expired' })
    expect(await service.create(second.preview.previewId, { windowId: 1, frameId: 1 }))
      .toMatchObject({ status: 'target_busy' })
    release()
    expect(await running).toMatchObject({ status: 'ok' })
  })
})
