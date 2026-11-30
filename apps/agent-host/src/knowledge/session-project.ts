import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import type { ApprovalGate } from '@agent-desktop/runtime-contracts'
import { PROJECT_TEMPLATES } from '@agent-desktop/desktop-protocol'
import { createProjectGenerator, generatorEntry } from './project-generator.js'
import type { ProjectGeneratorPin, ProjectGeneratorRequest } from './project-generator-contract.js'
import { publishNewProjectConfig } from './project-config-write.js'
import { builtInProjectTemplate } from './project-template.js'
import { readProjectKnowledgeLock } from './project-lock.js'
import { readKnowledgeReviews, reviewedForGenerator } from './review.js'
import type { KnowledgeSkillEntry, KnowledgeSkillStore } from './skill-store.js'
import { readVerifiedSkillText } from './source-tools.js'

export const SESSION_PROJECT_TOOL = 'mcu_project'
const TOOLCHAINS = ['MDK-ARM', 'IAR', 'EIDE', 'Makefile', 'CMake'] as const
const SHA256 = /^sha256:[0-9a-f]{64}$/u
const SDK_DIRECTORY = 'references/sources/sdk/'
export const PUYA_PROJECT_SKILL = 'mcu-project-puya'

type ProjectSource = { readonly templateId: string } | { readonly pin: ProjectGeneratorPin }

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function field(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function pinOf({ skillId, version, contentFingerprint }: KnowledgeSkillEntry): ProjectGeneratorPin {
  return { skillId, version, contentFingerprint }
}

function projectFiles(receipt: Record<string, unknown>): string[] {
  return (Array.isArray(receipt['files']) ? receipt['files'] : []).flatMap(value => {
    const file = record(value)
    const path = file === undefined ? undefined : field(file, 'path') ?? field(file, 'target')
    return path === undefined ? [] : [path]
  })
}

export function sessionProjectTool(options: {
  readonly workspaceRoot: string
  readonly store?: KnowledgeSkillStore | undefined
  readonly reviewFile: string
  readonly approval: ApprovalGate
  readonly approvalTimeoutMs: number
  readonly activeTurn: () => string | undefined
}) {
  const { store, workspaceRoot } = options
  const generator = createProjectGenerator()
  let planRevision = 0
  let selection: { turn: string; source: ProjectSource; vendor: string } | undefined
  let preview: {
    turn: string
    source: ProjectSource
    request: ProjectGeneratorRequest
    fingerprint: string
    entrySha256: string
    planHash: string
    descriptor: Record<string, unknown>
    files: string[]
    warnings: string[]
    rootIdentity: ReturnType<typeof rootIdentity>
  } | undefined

  function rootIdentity() {
    const path = realpathSync.native(workspaceRoot)
    const stat = lstatSync(path, { bigint: true })
    if (!stat.isDirectory()) throw new Error('工作区不是目录。')
    return { path, dev: stat.dev, ino: stat.ino }
  }

  function trustedGenerator(pin: ProjectGeneratorPin) {
    if (store === undefined) throw new Error('知识包用户库不可用。')
    const entry = store.resolve(pin.skillId, pin.version, pin.contentFingerprint)
    if (reviewedForGenerator(readKnowledgeReviews(options.reviewFile), entry) === undefined) {
      throw new Error('此版本缺少受信的工程生成器审阅记录。')
    }
    const directory = store.directory(entry)
    const manifest = store.manifest(entry)
    return { directory, manifest, entry: generatorEntry(directory, manifest), vendor: manifest.vendor }
  }

  function trustedSource(source: ProjectSource) {
    return 'templateId' in source ? builtInProjectTemplate(source.templateId) : trustedGenerator(source.pin)
  }

  function resolveTarget(input: Record<string, unknown>, turn: string) {
    const part = field(input, 'part')
    const skillId = field(input, 'skillId')
    const version = field(input, 'version')
    const fingerprint = field(input, 'contentFingerprint')
    const templateId = field(input, 'templateId')
    if (templateId !== undefined && (skillId !== undefined || version !== undefined || fingerprint !== undefined)) {
      throw new Error('工程模板和知识包生成器只能选择一个。')
    }
    const template = templateId === undefined
      ? (part === undefined || skillId !== undefined || version !== undefined || fingerprint !== undefined ? undefined
        : PROJECT_TEMPLATES.find(candidate => candidate.series.some(series => series.parts.some(value => value.toUpperCase() === part.toUpperCase()))))
      : PROJECT_TEMPLATES.find(candidate => candidate.id === templateId)
    if (templateId !== undefined && template === undefined) throw new Error('此厂商工程模板不可用。')
    if (template !== undefined) {
      const parts = template.series.flatMap(series => series.parts)
      if (part === undefined) return { status: 'needs_input', templateId: template.id, missing: ['part'], candidates: parts } as const
      const canonicalPart = parts.find(value => value.toUpperCase() === part.toUpperCase())
      if (canonicalPart === undefined) return { status: 'unsupported_part', templateId: template.id, part } as const
      return resolveProfile(input, turn, { templateId: template.id }, canonicalPart)
    }
    const matches = store === undefined ? [] : store.list().filter(entry => (skillId === undefined || skillId === entry.skillId)
      && (version === undefined || version === entry.version)
      && (fingerprint === undefined || fingerprint === entry.contentFingerprint))
      .flatMap(entry => {
        try { return [{ entry, pin: pinOf(entry), manifest: store.manifest(entry) }] }
        catch { return [] }
      })
      .filter(({ manifest }) => manifest.target['kind'] === 'mcu-series' && Array.isArray(manifest.target['parts'])
        && (part === undefined || (manifest.target['parts'] as string[]).some(value => value.toUpperCase() === part.toUpperCase())))
    const choices = (entries: typeof matches) => entries.slice(0, 20).map(({ pin, manifest }) => ({ ...pin, parts: manifest.target['parts'] }))
    if (part === undefined) return { status: 'needs_input', missing: ['part'], templates: PROJECT_TEMPLATES, candidates: choices(matches) } as const
    if (matches.length === 0) return { status: 'package_missing', part, message: '内置模板和已安装知识包均不支持该料号。' } as const
    const withGenerator = matches.filter(({ entry }) => entry.generatorSha256 !== undefined)
    if (withGenerator.length === 0) return { status: 'generator_unavailable', part, candidates: choices(matches) } as const
    const reviews = readKnowledgeReviews(options.reviewFile)
    const candidates = withGenerator.filter(({ entry }) => reviewedForGenerator(reviews, entry) !== undefined)
    if (candidates.length === 0) return { status: 'generator_not_authorized', part, candidates: choices(withGenerator),
      message: '此版本缺少受信的工程生成器审阅记录。' } as const
    if (candidates.length !== 1) return { status: 'needs_input', missing: ['skillId', 'version'], candidates: choices(candidates) } as const

    const { pin, manifest } = candidates[0]!
    const canonicalPart = (manifest.target['parts'] as string[]).find(value => value.toUpperCase() === part.toUpperCase())!
    return resolveProfile(input, turn, { pin }, canonicalPart)
  }

  function resolveProfile(input: Record<string, unknown>, turn: string, source: ProjectSource, part: string) {
    const { directory, manifest, entry, vendor } = trustedSource(source)
    const metadata = manifest.generator!
    const profiles = metadata.profiles.flatMap(series => {
      if (!/^[A-Za-z0-9_-]+$/u.test(series)) throw new Error('生成器 profile 名称无效。')
      const path = `${metadata.data}/project/profiles/${series}.json`
      const profile = record(JSON.parse(readVerifiedSkillText(directory, manifest, path).text))
      const partConfig = record(record(profile?.['parts'])?.[part])
      const sdk = record(profile?.['sdk'])
      return partConfig === undefined || sdk === undefined ? [] : [{ series, partConfig, sdk }]
    }).filter(profile => field(input, 'series') === undefined || field(input, 'series') === profile.series)
    if (profiles.length === 0) return { status: 'unsupported_part', part } as const
    if (profiles.length !== 1) return { status: 'needs_input', missing: ['series'], candidates: profiles.map(({ series }) => series) } as const
    const { series, partConfig, sdk } = profiles[0]!
    const packageName = field(partConfig, 'package')
    const sdkVersion = field(sdk, 'version')
    if (packageName === undefined || sdkVersion === undefined) throw new Error('生成器 profile 缺少封装或 SDK 版本。')
    if (field(input, 'package') !== undefined && field(input, 'package') !== packageName) throw new Error(`料号 ${part} 的封装为 ${packageName}。`)
    const root = rootIdentity()
    if (readdirSync(root.path).length > 0) throw new Error('当前工作区非空，请打开空目录创建工程。')
    selection = { turn, source, vendor }
    const guide = manifest.files.some(file => file.path === 'references/project/README.md') ? 'references/project/README.md' : undefined
    const vendorSkill = vendor === 'puya' ? PUYA_PROJECT_SKILL : undefined
    const receipt = { status: 'ready', ...source, guide, part, vendor, series, package: packageName, sdkVersion, vendorSkill } as const
    return { status: 'ready', receipt, source, directory, manifest, entry, sdk, root } as const
  }

  async function plan(input: Record<string, unknown>, turn: string, signal?: AbortSignal) {
    const revision = ++planRevision
    preview = undefined
    selection = undefined
    const resolved = resolveTarget(input, turn)
    if (resolved.status !== 'ready') return resolved
    const { directory, manifest, entry, sdk, root, source } = resolved
    const { status: _status, part, package: packageName, series, sdkVersion, ...selectedPackage } = resolved.receipt
    const system = field(sdk, 'system')
    const bundledSdkRoots = system === undefined ? [] : [...new Set(manifest.files.flatMap(({ path }) =>
      path.startsWith(SDK_DIRECTORY) && path.endsWith(`/${system}`)
        ? [join(directory, path.slice(0, -system.length - 1))] : []))]
    const sdkRoot = field(input, 'sdkRoot') ?? (bundledSdkRoots.length === 1 ? bundledSdkRoots[0] : undefined)
    const library = field(input, 'library')
    const toolchain = TOOLCHAINS.find(value => value === field(input, 'toolchain'))
    if (sdkRoot === undefined || (library !== 'HAL' && library !== 'LL') || toolchain === undefined) return {
      status: 'needs_input', ...selectedPackage, part, package: packageName, sdkVersion, bundledSdkRoots,
      missing: [...(sdkRoot === undefined ? ['sdkRoot'] : []), ...(library === 'HAL' || library === 'LL' ? [] : ['library']),
        ...(toolchain === undefined ? ['toolchain'] : [])],
    }
    if (!isAbsolute(sdkRoot)) throw new Error('SDK 路径必须是绝对路径。')
    const driverCopy = field(input, 'driverCopy')
    if (driverCopy !== undefined && driverCopy !== 'need' && driverCopy !== 'all') throw new Error('driverCopy 必须是 need 或 all。')
    const request: ProjectGeneratorRequest = {
      projectRoot: root.path, sdkRoot: realpathSync.native(sdkRoot), sdkVersion, part, package: packageName, series,
      library, toolchain, projectName: field(input, 'projectName') ?? basename(root.path),
      ...(driverCopy === undefined ? {} : { driverCopy }),
    }
    const receipt = await generator.plan(directory, manifest, request)
    signal?.throwIfAborted()
    if (revision !== planRevision) throw new Error('已有更新的工程预览请求。')
    const planHash = field(receipt, 'planHash')
    const descriptor = record(receipt['projectDescriptor'])
    const hardware = record(descriptor?.['hardware'])
    if (receipt['status'] !== 'ok' || receipt['projectRoot'] !== root.path || planHash === undefined || !SHA256.test(planHash)
      || descriptor?.['schemaVersion'] !== 1 || hardware?.['part'] !== part || hardware['packageName'] !== packageName) {
      throw new Error('生成器预览回执与工程目标不一致。')
    }
    if (options.activeTurn() !== turn) throw new Error('当前会话轮次已结束。')
    const files = projectFiles(receipt)
    const warnings = Array.isArray(receipt['warnings']) ? receipt['warnings'].filter((item): item is string => typeof item === 'string') : []
    preview = { turn, source, request, fingerprint: manifest.content_fingerprint, entrySha256: entry.sha256, planHash, descriptor, files, warnings, rootIdentity: root }
    return { status: 'ok', ...selectedPackage, request, planHash, fileCount: files.length, files: files.slice(0, 30), warnings, gaps: receipt['gaps'] }
  }

  async function create(toolCallId: string, input: Record<string, unknown>, turn: string, signal?: AbortSignal) {
    const selected = preview
    if (selected === undefined || selected.turn !== turn || input['planHash'] !== selected.planHash) {
      throw new Error('请先在本轮生成匹配的工程预览。')
    }
    preview = undefined
    selection = undefined
    const revision = planRevision
    const { source, request, fingerprint, planHash, entrySha256 } = selected
    const pin = 'pin' in source ? source.pin : undefined
    const assertRoot = () => {
      const current = rootIdentity()
      if (current.path !== selected.rootIdentity.path || current.dev !== selected.rootIdentity.dev || current.ino !== selected.rootIdentity.ino) {
        throw new Error('工作区目录已变化，请重新预览。')
      }
    }
    const target = trustedSource(source)
    if (target.manifest.content_fingerprint !== fingerprint || target.entry.sha256 !== entrySha256) {
      throw new Error('工程模板或知识包已变化，请重新预览。')
    }
    const expiresAt = Date.now() + options.approvalTimeoutMs
    const filesToWrite = ['mcustudio.json', ...selected.files]
    const actualInput = { ...request, contractVersion: 'project-generate/1', expectedPlanHash: planHash }
    const inputHash = createHash('sha256').update(JSON.stringify({ source, fingerprint, entrySha256, actualInput })).digest('hex')
    const origin = 'templateId' in source ? `工程模板：${source.templateId}` : `知识包：${source.pin.skillId}@${source.pin.version}`
    const decision = await options.approval.request({
      toolCallId, toolName: SESSION_PROJECT_TOOL, inputHash, proposalId: null, diff: '', diffHash: inputHash,
      paths: filesToWrite.slice(0, 30),
      command: basename(target.entry.path), args: ['create', '--request', JSON.stringify(actualInput), '--pack', target.directory],
      executable: null, cwd: request.projectRoot, expiresAt: new Date(expiresAt).toISOString(), evidenceRef: 'coding:mcu_project',
      justification: [`${origin} ${fingerprint}`, `计划文件项：${filesToWrite.length}`,
        ...filesToWrite.slice(0, 30), ...selected.warnings.slice(0, 10)].join('\n'),
    }, signal)
    if (decision.status !== 'approved') return { status: decision.status, projectRoot: request.projectRoot }
    const assertApproved = () => {
      if (trustedSource(source).manifest.content_fingerprint !== fingerprint) throw new Error('工程模板或知识包已变化，请重新预览。')
      if (signal?.aborted || options.activeTurn() !== turn || Date.now() >= expiresAt || planRevision !== revision) throw new Error('工程生成确认已失效。')
      assertRoot()
      if (readdirSync(request.projectRoot).length > 0) throw new Error('工作区已变化，请重新预览。')
    }
    assertApproved()
    const created = await generator.create(target.directory, target.manifest, {
      request, confirmation: { packFingerprint: fingerprint, entrySha256, planHash,
        projectRoot: request.projectRoot, sdkRoot: request.sdkRoot, toolchain: request.toolchain },
      beforeCreate: assertApproved,
    })
    if (created['status'] !== 'ok' || created['projectRoot'] !== request.projectRoot || created['planHash'] !== planHash) {
      throw new Error('生成器未返回匹配的成功回执，请检查工程目录。')
    }
    const projectRoot = request.projectRoot
    const files = projectFiles(created)
    const result = { projectRoot, files: files.slice(0, 30), fileCount: files.length, ...source, buildCommand: created['buildCommand'] }
    const assertProjectLock = () => {
      assertRoot()
      const lock = readProjectKnowledgeLock(projectRoot)
      if (pin === undefined || lock.status !== 'locked' || lock.part !== request.part || lock.packageName !== request.package || lock.skills.length !== 1
        || !lock.skills.some(value => value.skillId === pin.skillId && value.version === pin.version && value.contentFingerprint === pin.contentFingerprint)) {
        throw new Error('工程知识锁与生成计划不一致。')
      }
      return lock
    }
    let configWritten = false
    try {
      signal?.throwIfAborted()
      if (trustedSource(source).manifest.content_fingerprint !== fingerprint) throw new Error('工程模板或知识包已变化，请重新预览。')
      assertRoot()
      const verification = await generator.verify(target.directory, target.manifest, request, planHash)
      if (verification['status'] !== 'ok' || verification['projectRoot'] !== projectRoot || verification['planHash'] !== planHash) {
        return { status: 'verify_failed', ...result, configWritten, verification }
      }
      signal?.throwIfAborted()
      if (options.activeTurn() !== turn) throw new Error('当前会话轮次已结束。')
      if ('templateId' in source) {
        const template = PROJECT_TEMPLATES.find(candidate => candidate.id === source.templateId)!
        const config = { ...selected.descriptor, projectTemplate: { id: template.id, version: template.version, contentFingerprint: fingerprint }, knowledgeSkills: [] }
        publishNewProjectConfig(projectRoot, `${JSON.stringify(config, null, 2)}\n`, assertRoot)
        return { status: 'ok', ...result, configWritten: true, verification }
      }
      if (store === undefined) throw new Error('知识包用户库不可用。')
      const { pin } = source
      store.updateProjectReference(join(projectRoot, 'mcustudio.json'), () => {
        if (store.get(pin.skillId, pin.version)?.contentFingerprint !== pin.contentFingerprint) {
          throw new Error('生成工程所用的知识包已不可用。')
        }
        return { previous: [], next: [pin], save() {
          publishNewProjectConfig(projectRoot, `${JSON.stringify({ ...selected.descriptor, knowledgeSkills: [pin] }, null, 2)}\n`, assertRoot)
          configWritten = true
          assertProjectLock()
        } }
      })
      return { status: 'ok', ...result, configWritten, verification }
    } catch (error) {
      return { status: 'created_with_error', ...result, configWritten, message: error instanceof Error ? error.message : String(error) }
    }
  }

  const tool = {
    name: SESSION_PROJECT_TOOL,
    label: '创建 MCU 工程',
    description: 'Create an MCU project in the current empty workspace. Read firmware-workflow, use resolve to select a vendor template or an installed legacy generator, then plan and create with the current turn’s planHash. Create requests bound user approval.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['action'],
      properties: {
        action: { type: 'string', enum: ['resolve', 'plan', 'create'] }, planHash: { type: 'string' }, templateId: { type: 'string' },
        part: { type: 'string' }, package: { type: 'string' }, series: { type: 'string' },
        skillId: { type: 'string' }, version: { type: 'string' }, contentFingerprint: { type: 'string' }, sdkRoot: { type: 'string' },
        library: { type: 'string', enum: ['HAL', 'LL'] }, toolchain: { type: 'string', enum: TOOLCHAINS },
        projectName: { type: 'string' }, driverCopy: { type: 'string', enum: ['need', 'all'] },
      },
    } as never,
    async execute(toolCallId: string, raw: unknown, signal?: AbortSignal) {
      signal?.throwIfAborted()
      const turn = options.activeTurn()
      const input = record(raw)
      if (turn === undefined) throw new Error('当前会话不可执行工程生成。')
      const action = input?.['action']
      let receipt
      if (action === 'resolve' && input !== undefined) {
        planRevision++
        selection = undefined
        preview = undefined
        const resolved = resolveTarget(input, turn)
        receipt = resolved.status === 'ready' ? resolved.receipt : resolved
      } else if (action === 'plan' && input !== undefined) receipt = await plan(input, turn, signal)
      else if (action === 'create' && input !== undefined) receipt = await create(toolCallId, input, turn, signal)
      else throw new Error('请选择 resolve、plan 或 create。')
      return { content: [{ type: 'text' as const, text: JSON.stringify(receipt) }], details: receipt }
    },
  }
  return {
    tool,
    selectedPin: () => selection !== undefined && selection.turn === options.activeTurn() && 'pin' in selection.source ? selection.source.pin : undefined,
    canReadPuyaSkill: () => {
      if (selection?.vendor !== 'puya' || selection.turn !== options.activeTurn()) return false
      trustedSource(selection.source)
      return true
    },
  }
}
