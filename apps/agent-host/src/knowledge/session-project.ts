import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import type { ApprovalGate } from '@agent-desktop/runtime-contracts'
import { createProjectGenerator, generatorEntry } from './project-generator.js'
import type { ProjectGeneratorPin, ProjectGeneratorRequest } from './project-generator-contract.js'
import { publishNewProjectConfig } from './project-config-write.js'
import { readProjectKnowledgeLock } from './project-lock.js'
import { readKnowledgeReviews, reviewedForGenerator } from './review.js'
import type { KnowledgeSkillEntry, KnowledgeSkillStore } from './skill-store.js'
import { readVerifiedSkillText } from './source-tools.js'
import { readKnowledgeContents, type KnowledgeContents } from './knowledge-contents.js'
import type { ProjectSkillManifest } from './project-skills.js'
import { readInstalledTemplateSkill, type InstalledTemplate, type TemplateStore } from './template-store.js'
import { grantGeneratedProjectInstructions, plannedProjectInstructionsSha256 } from '../preferences.js'

export const SESSION_PROJECT_TOOL = 'mcu_project'
const TOOLCHAINS = ['MDK-ARM', 'IAR', 'EIDE', 'Makefile', 'CMake'] as const
const SHA256 = /^sha256:[0-9a-f]{64}$/u
const SDK_DIRECTORY = 'references/sources/sdk/'

type ProjectSource =
  | { readonly template: InstalledTemplate; readonly pin?: ProjectGeneratorPin }
  | { readonly pin: ProjectGeneratorPin }

interface PackSdk {
  readonly entry: KnowledgeSkillEntry
  readonly pin: ProjectGeneratorPin
  readonly manifest: ProjectSkillManifest
  readonly contents: KnowledgeContents & { readonly sdk: NonNullable<KnowledgeContents['sdk']> }
  readonly sdkRoot: string
  readonly directory: string
}

interface RuntimeSource {
  readonly directory: string
  readonly manifest: ProjectSkillManifest
  readonly entry: { readonly path: string; readonly sha256: string }
  readonly vendor: string
  readonly contentFingerprint: string
  readonly template?: InstalledTemplate
  readonly pack?: PackSdk
  readonly pin?: ProjectGeneratorPin
  readonly sdkRoot?: string
  readonly sdkVersion?: string
}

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

function samePart(left: string, right: string): boolean {
  return left.toUpperCase() === right.toUpperCase()
}

function templateManifest(template: InstalledTemplate): ProjectSkillManifest {
  return {
    ...template.manifest,
    format: 'mcustudio-knowledge-skill/0.1',
    skill_id: template.templateId,
    package_id: template.templateId,
    version: template.version,
    title: template.manifest.title ?? template.templateId,
    domain: 'mcu',
    vendor: template.manifest.vendor,
    subject: 'project-template',
    target: {},
    entry: 'SKILL.md',
    capabilities: [],
    content_fingerprint: template.contentFingerprint,
  } as unknown as ProjectSkillManifest
}

export function sessionProjectTool(options: {
  readonly workspaceRoot: string
  readonly store?: KnowledgeSkillStore | undefined
  readonly templateStore?: TemplateStore | undefined
  readonly reviewFile: string
  readonly preferenceDirectory?: string | undefined
  readonly approval: ApprovalGate
  readonly approvalTimeoutMs: number
  readonly activeTurn: () => string | undefined
}) {
  const { store, templateStore, workspaceRoot } = options
  const generator = createProjectGenerator()
  let planRevision = 0
  let selection: { turn: string; source: ProjectSource; vendor: string } | undefined
  let retryRules: { turn: string; planHash: string; grant(): Record<string, unknown> } | undefined
  let preview: {
    turn: string
    source: ProjectSource
    request: ProjectGeneratorRequest
    fingerprint: string
    entrySha256: string
    planHash: string
    instructionsSha256: string | null | undefined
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

  function reviewTemplate(template: InstalledTemplate) {
    const review = reviewedForGenerator(readKnowledgeReviews(options.reviewFile), {
      skillId: template.templateId,
      version: template.version,
      contentFingerprint: template.contentFingerprint,
      generatorSha256: template.entry.sha256.replace(/^sha256:/u, ''),
    })
    if (review === undefined) throw new Error('此模板版本缺少受信的生成器审阅记录。')
  }

  function trustedGenerator(pin: ProjectGeneratorPin) {
    if (store === undefined) throw new Error('知识包用户库不可用。')
    const entry = store.resolve(pin.skillId, pin.version, pin.contentFingerprint)
    if (reviewedForGenerator(readKnowledgeReviews(options.reviewFile), entry) === undefined) {
      throw new Error('此版本缺少受信的工程生成器审阅记录。')
    }
    const directory = store.directory(entry)
    const manifest = store.manifest(entry)
    return {
      directory,
      manifest,
      entry: generatorEntry(directory, manifest),
      vendor: manifest.vendor,
      contentFingerprint: manifest.content_fingerprint,
      pin,
    } satisfies RuntimeSource
  }

  function packSdk(entry: KnowledgeSkillEntry): PackSdk | undefined {
    if (store === undefined) return undefined
    const manifest = store.manifest(entry)
    const directory = store.directory(entry)
    let contents: KnowledgeContents | undefined
    try {
      contents = readKnowledgeContents(directory, manifest)
    } catch {
      return undefined
    }
    if (contents?.sdk === undefined) return undefined
    return {
      entry,
      pin: pinOf(entry),
      manifest,
      contents: { ...contents, sdk: contents.sdk },
      directory,
      sdkRoot: join(directory, ...contents.sdk.root.split('/')),
    }
  }

  function templateRuntime(template: InstalledTemplate, pack?: PackSdk): RuntimeSource {
    reviewTemplate(template)
    const manifest = templateManifest(template)
    return {
      directory: template.directory,
      manifest,
      entry: template.entry,
      vendor: template.manifest.vendor,
      contentFingerprint: template.contentFingerprint,
      template,
      ...(pack === undefined ? {} : { pack, pin: pack.pin, sdkRoot: pack.sdkRoot, sdkVersion: pack.contents.sdk.version }),
    }
  }

  function trustedSource(source: ProjectSource): RuntimeSource {
    if ('template' in source) {
      if (templateStore === undefined) throw new Error('工程模板库不可用。')
      const template = templateStore.resolve(source.template.templateId, source.template.version, source.template.contentFingerprint)
      const pack = source.pin === undefined ? undefined : store?.resolve(source.pin.skillId, source.pin.version, source.pin.contentFingerprint)
      if (source.pin !== undefined && pack === undefined) throw new Error('知识包用户库不可用。')
      const packSdkValue = pack === undefined ? undefined : packSdk(pack)
      return templateRuntime(template, packSdkValue)
    }
    return trustedGenerator(source.pin)
  }

  function templateSummaries() {
    return (templateStore?.list() ?? []).slice(0, 20).map(template => ({
      templateId: template.templateId,
      vendor: template.manifest.vendor,
      version: template.version,
      supports: template.manifest.supports,
    }))
  }

  function packCandidates(part: string, sdkVersion?: string) {
    if (store === undefined) return []
    return store.list().flatMap(entry => {
      try {
        const manifest = store.manifest(entry)
        const parts = Array.isArray(manifest.target['parts']) ? manifest.target['parts'] as string[] : []
        if (!parts.some(value => samePart(value, part))) return []
        const sdk = packSdk(entry)
        if (sdk === undefined || (sdkVersion !== undefined && sdk.contents.sdk.version !== sdkVersion)) return []
        return [{ sdk, pin: sdk.pin, parts, sdkVersion: sdk.contents.sdk.version }]
      } catch {
        return []
      }
    })
  }

  function resolvePack(input: Record<string, unknown>, part: string, sdkVersion: string): PackSdk | { readonly status: 'needs_input' | 'sdk_missing'; readonly message?: string; readonly candidates?: readonly unknown[]; readonly missing?: readonly string[] } {
    if (store === undefined) return { status: 'sdk_missing', message: '知识包用户库不可用，请先安装带 SDK 的知识包。' }
    const skillId = field(input, 'skillId')
    const version = field(input, 'version')
    const fingerprint = field(input, 'contentFingerprint')
    if (skillId !== undefined || version !== undefined || fingerprint !== undefined) {
      if (skillId === undefined || version === undefined || fingerprint === undefined) {
        return { status: 'needs_input', missing: ['skillId', 'version', 'contentFingerprint'] }
      }
      const entry = store.resolve(skillId, version, fingerprint)
      const sdk = packSdk(entry)
      if (sdk === undefined) return { status: 'sdk_missing', message: '所选知识包没有声明的包内 SDK。' }
      if (sdk.contents.sdk.version !== sdkVersion) return { status: 'sdk_missing', message: `知识包 SDK ${sdk.contents.sdk.version} 与模板要求的 ${sdkVersion} 不一致。` }
      const parts = Array.isArray(sdk.manifest.target['parts']) ? sdk.manifest.target['parts'] as string[] : []
      if (!parts.some(value => samePart(value, part))) return { status: 'needs_input', message: '所选知识包不覆盖该型号。', missing: ['skillId', 'version'] }
      return sdk
    }
    const candidates = packCandidates(part, sdkVersion)
    if (candidates.length === 0) return { status: 'sdk_missing', message: `没有已安装知识包提供该模板所需的 SDK ${sdkVersion}。` }
    if (candidates.length > 1) {
      return { status: 'needs_input', missing: ['skillId', 'version'], candidates: candidates.slice(0, 20).map(row => row.pin) }
    }
    return candidates[0]!.sdk
  }

  function resolveTemplate(input: Record<string, unknown>, turn: string, template: InstalledTemplate) {
    const part = field(input, 'part')
    const supports = template.manifest.supports.filter(support => part !== undefined && samePart(support.part, part))
    if (part === undefined) {
      return {
        status: 'needs_input', templateId: template.templateId, missing: ['part'],
        candidates: [...new Set(template.manifest.supports.map(support => support.part))],
      } as const
    }
    if (supports.length === 0) return { status: 'unsupported_part', templateId: template.templateId, part } as const
    const series = field(input, 'series')
    const packageName = field(input, 'package')
    const narrowed = supports.filter(support => (series === undefined || support.series === series)
      && (packageName === undefined || support.packageName === packageName))
    if (narrowed.length === 0) return { status: 'unsupported_combo', templateId: template.templateId, part } as const
    const distinct = new Map(narrowed.map(support => [`${support.series}\u0000${support.packageName}`, support]))
    if (distinct.size > 1 && series === undefined) {
      return { status: 'needs_input', templateId: template.templateId, missing: ['series'], candidates: [...new Set(narrowed.map(support => support.series))] } as const
    }
    const support = narrowed[0]!
    const pack = resolvePack(input, part, support.sdkVersion)
    if ('status' in pack) return { ...pack, templateId: template.templateId, part, sdkVersion: support.sdkVersion }
    const runtime = templateRuntime(template, pack)
    const metadata = runtime.manifest.generator!
    const hasSeriesData = metadata.dataSource === 'knowledge'
    const profileDirectory = hasSeriesData ? pack.directory : template.directory
    const profileManifest = hasSeriesData ? pack.manifest : runtime.manifest
    const profiles = metadata.profiles.filter(profileSeries => !hasSeriesData || profileSeries === support.series).flatMap(seriesName => {
      if (!/^[A-Za-z0-9_-]+$/u.test(seriesName)) throw new Error('生成器 profile 名称无效。')
      const path = `${metadata.data}/project/profiles/${seriesName}.json`
      const profile = record(JSON.parse(readVerifiedSkillText(profileDirectory, profileManifest, path).text))
      const partConfig = record(record(profile?.['parts'])?.[part])
      const sdk = record(profile?.['sdk'])
      return partConfig === undefined || sdk === undefined ? [] : [{ series: seriesName, partConfig, sdk }]
    }).filter(profile => series === undefined || profile.series === series)
    if (profiles.length === 0) return { status: 'unsupported_part', templateId: template.templateId, part } as const
    if (profiles.length !== 1) {
      return { status: 'needs_input', templateId: template.templateId, missing: ['series'], candidates: profiles.map(profile => profile.series) } as const
    }
    const { series: profileSeries, partConfig, sdk } = profiles[0]!
    const profilePackage = field(partConfig, 'package')
    const sdkVersion = field(sdk, 'version')
    if (profilePackage === undefined || sdkVersion === undefined) throw new Error('生成器 profile 缺少封装或 SDK 版本。')
    if (support.packageName !== profilePackage || support.series !== profileSeries || support.sdkVersion !== sdkVersion) {
      return { status: 'unsupported_combo', templateId: template.templateId, part, message: '模板清单与生成器 profile 不一致。' } as const
    }
    if (packageName !== undefined && packageName !== profilePackage) throw new Error(`料号 ${part} 的封装为 ${profilePackage}。`)
    if (pack.contents.sdk.version !== sdkVersion) {
      return { status: 'sdk_missing', templateId: template.templateId, part, message: `知识包 SDK ${pack.contents.sdk.version} 与模板 profile ${sdkVersion} 不一致。` } as const
    }
    const root = rootIdentity()
    if (readdirSync(root.path).length > 0) throw new Error('当前工作区非空，请打开空目录创建工程。')
    selection = { turn, source: { template, pin: pack.pin }, vendor: template.manifest.vendor }
    const guide = template.manifest.files.some(file => file.path === 'references/project/README.md') ? 'references/project/README.md' : undefined
    const receipt = {
      status: 'ready', templateId: template.templateId, templateVersion: template.version,
      templateContentFingerprint: template.contentFingerprint,
      skillId: pack.pin.skillId, version: pack.pin.version, contentFingerprint: pack.pin.contentFingerprint,
      guide, part, vendor: template.manifest.vendor, series: profileSeries, package: profilePackage,
      sdkVersion, vendorSkill: template.skillName,
    } as const
    return { status: 'ready', receipt, source: { template, pin: pack.pin } as ProjectSource,
      directory: template.directory, manifest: runtime.manifest, entry: runtime.entry, sdk, root, sdkRoot: pack.sdkRoot,
      ...(metadata.dataSource === 'knowledge' ? { knowledgeDirectory: pack.directory } : {}),
    } as const
  }

  function legacyResolveProfile(input: Record<string, unknown>, turn: string, pin: ProjectGeneratorPin, part: string) {
    const { directory, manifest, entry, vendor } = trustedGenerator(pin)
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
    selection = { turn, source: { pin }, vendor }
    const guide = manifest.files.some(file => file.path === 'references/project/README.md') ? 'references/project/README.md' : undefined
    const receipt = { status: 'ready', ...pin, guide, part, vendor, series, package: packageName, sdkVersion } as const
    return { status: 'ready', receipt, source: { pin } as ProjectSource, directory, manifest, entry, sdk, root } as const
  }

  function resolveTarget(input: Record<string, unknown>, turn: string) {
    const part = field(input, 'part')
    const templateId = field(input, 'templateId')
    const templateVersion = field(input, 'templateVersion')
    const skillId = field(input, 'skillId')
    const version = field(input, 'version')
    const fingerprint = field(input, 'contentFingerprint')
    if (templateId !== undefined) {
      if (templateStore === undefined) throw new Error('工程模板库不可用。')
      const template = templateStore.get(templateId, templateVersion)
      if (template === undefined) throw new Error('此厂商工程模板不可用。')
      return resolveTemplate(input, turn, template)
    }
    if (templateStore !== undefined && part !== undefined && skillId === undefined && version === undefined && fingerprint === undefined) {
      const candidates = templateStore.list().filter(template => template.manifest.supports.some(support => samePart(support.part, part)))
      if (candidates.length === 1) return resolveTemplate(input, turn, candidates[0]!)
      if (candidates.length > 1) {
        return { status: 'needs_input', missing: ['templateId'], templates: templateSummaries() } as const
      }
    }
    const matches = store === undefined ? [] : store.list().filter(entry => (skillId === undefined || skillId === entry.skillId)
      && (version === undefined || version === entry.version)
      && (fingerprint === undefined || fingerprint === entry.contentFingerprint))
      .flatMap(entry => {
        try { return [{ entry, pin: pinOf(entry), manifest: store.manifest(entry) }] } catch { return [] }
      })
      .filter(({ manifest }) => manifest.target['kind'] === 'mcu-series' && Array.isArray(manifest.target['parts'])
        && (part === undefined || (manifest.target['parts'] as string[]).some(value => samePart(value, part))))
    const choices = (entries: typeof matches) => entries.slice(0, 20).map(({ pin, manifest }) => ({ ...pin, parts: manifest.target['parts'] }))
    if (part === undefined) return { status: 'needs_input', missing: ['part'], templates: templateSummaries(), candidates: choices(matches) } as const
    if (matches.length === 0) return { status: 'package_missing', part, message: '没有已安装模板或知识包支持该料号。' } as const
    const withGenerator = matches.filter(({ entry }) => entry.generatorSha256 !== undefined)
    if (withGenerator.length === 0) return { status: 'generator_unavailable', part, candidates: choices(matches) } as const
    const reviews = readKnowledgeReviews(options.reviewFile)
    const candidates = withGenerator.filter(({ entry }) => reviewedForGenerator(reviews, entry) !== undefined)
    if (candidates.length === 0) return { status: 'generator_not_authorized', part, candidates: choices(withGenerator),
      message: '此版本缺少受信的工程生成器审阅记录。' } as const
    if (candidates.length !== 1) return { status: 'needs_input', missing: ['skillId', 'version'], candidates: choices(candidates) } as const
    const { pin, manifest } = candidates[0]!
    const canonicalPart = (manifest.target['parts'] as string[]).find(value => samePart(value, part))!
    return legacyResolveProfile(input, turn, pin, canonicalPart)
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
    const resolvedSdkRoot = 'sdkRoot' in resolved && typeof resolved.sdkRoot === 'string' ? resolved.sdkRoot : undefined
    const sdkRoot = field(input, 'sdkRoot') ?? resolvedSdkRoot
      ?? (bundledSdkRoots.length === 1 ? bundledSdkRoots[0] : undefined)
    const library = field(input, 'library')
    const toolchain = TOOLCHAINS.find(value => value === field(input, 'toolchain'))
    if (sdkRoot === undefined || (library !== 'HAL' && library !== 'LL') || toolchain === undefined) return {
      status: 'needs_input', ...selectedPackage, part, package: packageName, sdkVersion, bundledSdkRoots,
      missing: [...(sdkRoot === undefined ? ['sdkRoot'] : []), ...(library === 'HAL' || library === 'LL' ? [] : ['library']),
        ...(toolchain === undefined ? ['toolchain'] : [])],
    }
    if ('template' in source) {
      const support = source.template.manifest.supports.find(value => samePart(value.part, part)
        && value.packageName === packageName && value.library === library && value.toolchain === toolchain)
      if (support === undefined) return { status: 'unsupported_combo', ...selectedPackage, part, package: packageName, library, toolchain }
    }
    if (!isAbsolute(sdkRoot)) throw new Error('SDK 路径必须是绝对路径。')
    const driverCopy = field(input, 'driverCopy')
    if (driverCopy !== undefined && driverCopy !== 'need' && driverCopy !== 'all') throw new Error('driverCopy 必须是 need 或 all。')
    const request: ProjectGeneratorRequest = {
      projectRoot: root.path, sdkRoot: realpathSync.native(sdkRoot), sdkVersion, part, package: packageName, series,
      ...('knowledgeDirectory' in resolved && typeof resolved.knowledgeDirectory === 'string'
        ? { knowledgeDirectory: resolved.knowledgeDirectory } : {}),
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
    preview = { turn, source, request, fingerprint: manifest.content_fingerprint, entrySha256: entry.sha256, planHash, descriptor, files, warnings,
      instructionsSha256: 'template' in source ? plannedProjectInstructionsSha256(receipt) : undefined, rootIdentity: root }
    return { status: 'ok', ...selectedPackage, request, planHash, fileCount: files.length, files: files.slice(0, 30), warnings, gaps: receipt['gaps'] }
  }

  async function create(toolCallId: string, input: Record<string, unknown>, turn: string, signal?: AbortSignal) {
    if (retryRules?.turn === turn && retryRules.planHash === input['planHash']) {
      signal?.throwIfAborted()
      return retryRules.grant()
    }
    const selected = preview
    if (selected === undefined || selected.turn !== turn || input['planHash'] !== selected.planHash) {
      throw new Error('请先在本轮生成匹配的工程预览。')
    }
    preview = undefined
    selection = undefined
    const revision = planRevision
    const { source, request, fingerprint, planHash, entrySha256 } = selected
    const pin = source.pin
    const templatePin = 'template' in source ? {
      id: source.template.templateId, version: source.template.version,
      contentFingerprint: source.template.contentFingerprint,
    } : undefined
    const assertRoot = () => {
      const current = rootIdentity()
      if (current.path !== selected.rootIdentity.path || current.dev !== selected.rootIdentity.dev || current.ino !== selected.rootIdentity.ino) {
        throw new Error('工作区目录已变化，请重新预览。')
      }
    }
    const target = trustedSource(source)
    if (target.contentFingerprint !== fingerprint || target.entry.sha256 !== entrySha256) {
      throw new Error('工程模板或知识包已变化，请重新预览。')
    }
    const expiresAt = Date.now() + options.approvalTimeoutMs
    const filesToWrite = ['mcustudio.json', ...selected.files]
    const actualInput = { ...request, contractVersion: 'project-generate/1', expectedPlanHash: planHash }
    const inputHash = createHash('sha256').update(JSON.stringify({ source, fingerprint, entrySha256, actualInput })).digest('hex')
    const origin = templatePin !== undefined
      ? `工程模板：${templatePin.id}@${templatePin.version}`
      : pin === undefined ? '工程模板' : `知识包：${pin.skillId}@${pin.version}`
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
      if (trustedSource(source).contentFingerprint !== fingerprint) throw new Error('工程模板或知识包已变化，请重新预览。')
      if (signal?.aborted || options.activeTurn() !== turn || Date.now() >= expiresAt || planRevision !== revision) throw new Error('工程生成确认已失效。')
      assertRoot()
      if (readdirSync(request.projectRoot).length > 0) throw new Error('工作区已变化，请重新预览。')
    }
    assertApproved()
    const created = await generator.create(target.directory, target.manifest, {
      request, confirmation: { packFingerprint: fingerprint, entrySha256, planHash,
        projectRoot: request.projectRoot, sdkRoot: request.sdkRoot, toolchain: request.toolchain,
        ...(request.knowledgeDirectory === undefined ? {} : { knowledgeDirectory: request.knowledgeDirectory }),
      },
      beforeCreate: assertApproved,
    })
    if (created['status'] !== 'ok' || created['projectRoot'] !== request.projectRoot || created['planHash'] !== planHash) {
      throw new Error('生成器未返回匹配的成功回执，请检查工程目录。')
    }
    const projectRoot = request.projectRoot
    const files = projectFiles(created)
    const result = {
      projectRoot, files: files.slice(0, 30), fileCount: files.length,
      ...(templatePin === undefined ? {} : { templateId: templatePin.id, templateVersion: templatePin.version }),
      ...(pin === undefined ? {} : { knowledgeSkill: pin }),
      buildCommand: created['buildCommand'],
    }
    const assertProjectLock = () => {
      assertRoot()
      if (pin === undefined) return
      const lock = readProjectKnowledgeLock(projectRoot)
      if (lock.status !== 'locked' || lock.part !== request.part || lock.packageName !== request.package || lock.skills.length !== 1
        || !lock.skills.some(value => value.skillId === pin.skillId && value.version === pin.version && value.contentFingerprint === pin.contentFingerprint)) {
        throw new Error('工程知识锁与生成计划不一致。')
      }
    }
    let configWritten = false
    const complete = (verification: Record<string, unknown>) => {
      const completed = { status: 'ok', ...result, configWritten, verification }
      const digest = selected.instructionsSha256
      if (digest === undefined) return completed
      if (digest === null) return { ...completed, warnings: ['工程根 AGENTS.md 授权未登记：生成预览缺少根规则的有效摘要。'] }
      const grant = () => {
        try {
          if (Date.now() >= expiresAt || options.activeTurn() !== turn) throw new Error('工程创建确认已过期。')
          grantGeneratedProjectInstructions(projectRoot, digest, options.preferenceDirectory, assertRoot)
          retryRules = undefined
          return completed
        } catch (error) {
          return { ...completed, warnings: [`工程根 AGENTS.md 授权未登记：${error instanceof Error ? error.message : String(error)}`] }
        }
      }
      retryRules = { turn, planHash, grant }
      return grant()
    }
    try {
      signal?.throwIfAborted()
      if (trustedSource(source).contentFingerprint !== fingerprint) throw new Error('工程模板或知识包已变化，请重新预览。')
      assertRoot()
      const verification = await generator.verify(target.directory, target.manifest, request, planHash)
      if (verification['status'] !== 'ok' || verification['projectRoot'] !== projectRoot || verification['planHash'] !== planHash) {
        return { status: 'verify_failed', ...result, configWritten, verification }
      }
      signal?.throwIfAborted()
      if (options.activeTurn() !== turn) throw new Error('当前会话轮次已结束。')
      const config = {
        ...selected.descriptor,
        ...(templatePin === undefined ? {} : { projectTemplate: templatePin }),
        knowledgeSkills: pin === undefined ? [] : [pin],
      }
      if (pin === undefined) {
        publishNewProjectConfig(projectRoot, `${JSON.stringify(config, null, 2)}\n`, assertRoot)
        configWritten = true
        return complete(verification)
      }
      if (store === undefined) throw new Error('知识包用户库不可用。')
      store.updateProjectReference(join(projectRoot, 'mcustudio.json'), () => {
        if (store.get(pin.skillId, pin.version)?.contentFingerprint !== pin.contentFingerprint) {
          throw new Error('生成工程所用的知识包已不可用。')
        }
        return { previous: [], next: [pin], save() {
          publishNewProjectConfig(projectRoot, `${JSON.stringify(config, null, 2)}\n`, assertRoot)
          configWritten = true
          assertProjectLock()
        } }
      })
      return complete(verification)
    } catch (error) {
      return { status: 'created_with_error', ...result, configWritten, message: error instanceof Error ? error.message : String(error) }
    }
  }

  const tool = {
    name: SESSION_PROJECT_TOOL,
    label: '创建 MCU 工程',
    description: 'Create an MCU project in the current empty workspace. Read firmware-workflow, use resolve to select an installed project template and compatible knowledge package, then plan and create with the current turn’s planHash. Create requests bound user approval.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['action'],
      properties: {
        action: { type: 'string', enum: ['resolve', 'plan', 'create'] }, planHash: { type: 'string' }, templateId: { type: 'string' },
        templateVersion: { type: 'string' },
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
        retryRules = undefined
        const resolved = resolveTarget(input, turn)
        receipt = resolved.status === 'ready' ? resolved.receipt : resolved
      } else if (action === 'plan' && input !== undefined) {
        retryRules = undefined
        receipt = await plan(input, turn, signal)
      }
      else if (action === 'create' && input !== undefined) receipt = await create(toolCallId, input, turn, signal)
      else throw new Error('请选择 resolve、plan 或 create。')
      return { content: [{ type: 'text' as const, text: JSON.stringify(receipt) }], details: receipt }
    },
  }
  return {
    tool,
    selectedPin: () => selection !== undefined && selection.turn === options.activeTurn() ? selection.source.pin : undefined,
    readTemplateSkill: (name: string, path: string) => {
      if (selection === undefined || selection.turn !== options.activeTurn() || !('template' in selection.source)) return undefined
      const template = selection.source.template
      if (template.skillName !== name) return undefined
      reviewTemplate(template)
      return readInstalledTemplateSkill(template, path)
    },
  }
}
