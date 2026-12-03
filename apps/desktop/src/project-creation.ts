/**
 * Main 创建服务：无会话预览、一次确认、安装知识包、生成骨架、写工程配置。
 * 资源解析和配置写入通过依赖注入，便于 Main 接线和单项故障测试。
 */
import type { StudioAssetSupport } from './project-creation-ui.js'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, rmdirSync, rmSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { createProjectGenerator, grantGeneratedProjectInstructions, plannedProjectInstructionsSha256 } from '@agent-desktop/desktop-host/knowledge'
import type {
  ProjectCreationFailure,
  ProjectCreationKnowledgeInfo,
  ProjectCreationKnowledgePin,
  ProjectCreationPreviewResult,
  ProjectCreationProgress,
  ProjectCreationReceipt,
  ProjectCreationRequest,
  ProjectCreationResult,
  ProjectCreationSdkInfo,
  ProjectCreationStage,
  ProjectCreationTemplatePin,
} from '@agent-desktop/desktop-protocol'
import { initializeProjectGit } from './project-git.js'
import type { ProjectGeneratorConfirmation, ProjectGeneratorRequest } from './project-generator-contract.js'

const SHA256 = /^sha256:[a-f0-9]{64}$/u
const RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu
const DEFAULT_TTL_MS = 10 * 60 * 1000

type Generator = ReturnType<typeof createProjectGenerator>
type GeneratorManifest = Parameters<Generator['plan']>[1]

export interface CreationTemplateResource {
  readonly vendor: string
  readonly pin: ProjectCreationTemplatePin
  readonly title?: string
  readonly skillName: string
  readonly directory: string
  readonly supports: readonly StudioAssetSupport[]
  readonly generatorManifest: GeneratorManifest
  readonly prepareProjectHook?: (plannedFiles: readonly unknown[]) => ((projectRoot: string) => void) | undefined
}

export interface CreationKnowledgeResource {
  readonly vendor: string
  readonly target: Readonly<Record<string, unknown>>
  readonly pin: ProjectCreationKnowledgePin
  readonly preview: ProjectCreationKnowledgeInfo
  readonly sdk: ProjectCreationSdkInfo
  readonly directory: string
  readonly install: () => void | Promise<void>
  /** 在线下载的暂存目录；安装在创建成功后仍要保留到生成结束。 */
  readonly dispose?: () => void
}

export interface ProjectCreationResources {
  resolveTemplate(pin: ProjectCreationTemplatePin): CreationTemplateResource
  prepareKnowledge(pin: ProjectCreationKnowledgePin): CreationKnowledgeResource | Promise<CreationKnowledgeResource>
  verifyTemplate(pin: ProjectCreationTemplatePin): void
}

export interface ProjectCreationConfigWriter {
  publish(input: { readonly projectRoot: string; readonly config: Record<string, unknown>; readonly assertCurrent: () => void }): void
  registerReference(input: { readonly projectRoot: string; readonly pin: ProjectCreationKnowledgePin }): void
  reconcileReference(input: { readonly projectRoot: string; readonly pin: ProjectCreationKnowledgePin }): void
}

export interface ProjectCreationContext {
  readonly windowId: number
  readonly frameId: number
  readonly readOnly?: boolean
  readonly onProgress?: (progress: ProjectCreationProgress) => void
}

export interface ProjectCreationServiceOptions {
  readonly resources: ProjectCreationResources
  readonly config: ProjectCreationConfigWriter
  readonly preferenceDirectory?: string
  readonly generator?: Generator
  readonly runGitInit?: (projectRoot: string) => Promise<void>
  readonly now?: () => number
  readonly ttlMs?: number
}

interface TargetState {
  readonly path: string
  readonly exists: boolean
  readonly empty: boolean
  readonly dev?: bigint
  readonly ino?: bigint
}

interface PreviewState {
  readonly previewId: string
  readonly windowId: number
  readonly frameId: number
  readonly request: ProjectCreationRequest
  readonly projectRoot: string
  readonly target: TargetState
  readonly template: CreationTemplateResource
  readonly knowledge: CreationKnowledgeResource
  readonly generatorRequest: ProjectGeneratorRequest
  readonly planHash: string
  readonly instructionsSha256: string | null | undefined
  readonly files: readonly string[]
  readonly warnings: readonly string[]
  readonly enableProjectHook?: (projectRoot: string) => void
  readonly expiresAt: number
}

interface CreationAttempt {
  readonly windowId: number
  readonly frameId: number
  readonly expiresAt: number
  result: Promise<ProjectCreationResult>
  retryRules?: () => void
}

const RULES_WARNING = '工程根 AGENTS.md 授权未登记：'

function failure(stage: ProjectCreationStage, error: unknown, projectRoot?: string, receipt?: ProjectCreationReceipt): ProjectCreationFailure {
  return {
    status: 'failed', stage,
    message: error instanceof Error ? error.message : String(error),
    ...(projectRoot === undefined ? {} : { projectRoot }),
    ...(receipt === undefined ? {} : { receipt }),
  }
}

function projectName(name: string): string {
  // oxlint-disable-next-line no-control-regex -- Windows file names must not contain control characters.
  const hasControl = /[\u0000-\u001f\u007f]/u.test(name)
  if (name === '' || name.length > 128 || name === '.' || name === '..' || /[\\/:*?"<>|]/u.test(name)
    || /[ .]$/u.test(name) || hasControl || RESERVED.test(name)) {
    throw new Error('工程名称无效。')
  }
  return name
}

function targetState(path: string): TargetState {
  if (!existsSync(path)) return { path, exists: false, empty: true }
  const info = lstatSync(path, { bigint: true })
  if (info.isSymbolicLink()) throw new Error('目标目录不能是符号链接或 junction。')
  if (!info.isDirectory()) throw new Error('目标路径不是目录。')
  const entries = readdirSync(path)
  return entries.length === 0
    ? { path, exists: true, empty: true, dev: info.dev, ino: info.ino }
    : { path, exists: true, empty: false, dev: info.dev, ino: info.ino }
}

function assertTarget(target: TargetState): void {
  const current = targetState(target.path)
  if (current.exists !== target.exists || current.empty !== target.empty
    || (target.exists && (current.dev !== target.dev || current.ino !== target.ino))) {
    throw new Error('目标目录状态已变化，请重新预览。')
  }
}

/** 生成后目标必然非空；这里只核对目录身份，不把生成文件当成用户改动。 */
function assertIdentity(target: TargetState): void {
  if (!existsSync(target.path)) throw new Error('目标目录已消失，请重新预览。')
  const info = lstatSync(target.path, { bigint: true })
  if (info.isSymbolicLink() || !info.isDirectory() || relative(target.path, realpathSync.native(target.path)) !== '') {
    throw new Error('目标目录已变化，请重新预览。')
  }
  if (target.exists && (info.dev !== target.dev || info.ino !== target.ino)) {
    throw new Error('目标目录身份已变化，请重新预览。')
  }
}

function pathInside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function filesOf(receipt: Record<string, unknown>): string[] {
  const files = Array.isArray(receipt['files']) ? receipt['files'] : []
  return files.flatMap(value => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return []
    const row = value as Record<string, unknown>
    const path = typeof row['path'] === 'string' ? row['path'] : typeof row['target'] === 'string' ? row['target'] : undefined
    return path === undefined ? [] : [path]
  })
}

function warningsOf(receipt: Record<string, unknown>): string[] {
  return Array.isArray(receipt['warnings']) ? receipt['warnings'].filter((value): value is string => typeof value === 'string') : []
}

function cleanup(projectRoot: string, target: TargetState, files: readonly string[]): void {
  for (const file of files) {
    const path = resolve(projectRoot, ...file.split('/'))
    if (!pathInside(projectRoot, path)) continue
    rmSync(path, { recursive: true, force: true })
    let current = dirname(path)
    while (current !== projectRoot && pathInside(projectRoot, current)) {
      try {
        if (readdirSync(current).length > 0) break
        rmdirSync(current)
        current = dirname(current)
      } catch {
        break
      }
    }
  }
  try {
    if (!target.exists && existsSync(projectRoot) && readdirSync(projectRoot).length === 0) rmdirSync(projectRoot)
  } catch { /* Leave user files untouched. */ }
}

export function readProjectCreationReceipt(projectRoot: string): ProjectCreationReceipt | null {
  try {
    const value = JSON.parse(readFileSync(join(projectRoot, 'mcustudio.json'), 'utf8')) as unknown
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
    const receipt = (value as Record<string, unknown>)['projectCreation']
    if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) return null
    const row = receipt as Record<string, unknown>
    if (typeof row['projectRoot'] !== 'string' || typeof row['planHash'] !== 'string' || !SHA256.test(row['planHash'])
      || !Array.isArray(row['files']) || !Array.isArray(row['warnings'])) return null
    return row as unknown as ProjectCreationReceipt
  } catch {
    return null
  }
}

export class ProjectCreationService {
  private readonly resources: ProjectCreationResources
  private readonly config: ProjectCreationConfigWriter
  private readonly preferenceDirectory: string | undefined
  private readonly generator: Generator
  private readonly runGitInit: ProjectCreationServiceOptions['runGitInit']
  private readonly now: () => number
  private readonly ttlMs: number
  private readonly previews = new Map<string, PreviewState>()
  private readonly attempts = new Map<string, CreationAttempt>()
  private readonly activeTargets = new Set<string>()

  constructor(options: ProjectCreationServiceOptions) {
    this.resources = options.resources
    this.config = options.config
    this.preferenceDirectory = options.preferenceDirectory
    this.generator = options.generator ?? createProjectGenerator()
    this.runGitInit = options.runGitInit
    this.now = options.now ?? Date.now
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS
  }

  async preview(request: ProjectCreationRequest, context: ProjectCreationContext): Promise<ProjectCreationPreviewResult> {
    if (context.readOnly === true) return failure('preview', new Error('当前为只读模式，不能创建工程。'))
    let target: TargetState | undefined
    let preparedKnowledge: CreationKnowledgeResource | undefined
    try {
      if (!isAbsolute(request.parentDirectory)) throw new Error('父目录必须是绝对路径。')
      const parentInfo = lstatSync(request.parentDirectory)
      if (parentInfo.isSymbolicLink() || !parentInfo.isDirectory()) throw new Error('父目录必须是普通目录。')
      const parent = realpathSync.native(request.parentDirectory)
      const root = join(parent, projectName(request.projectName))
      target = targetState(root)
      if (target.exists && !target.empty) throw new Error('目标目录非空，请另选空目录。')
      const template = this.resources.resolveTemplate(request.template)
      if (template.pin.templateId !== request.template.templateId || template.pin.version !== request.template.version
        || template.pin.contentFingerprint !== request.template.contentFingerprint) {
        throw new Error('模板身份与请求不一致。')
      }
      this.resources.verifyTemplate(request.template)
      const knowledge = await this.resources.prepareKnowledge(request.knowledge)
      preparedKnowledge = knowledge
      if (knowledge.pin.skillId !== request.knowledge.skillId || knowledge.pin.version !== request.knowledge.version
        || knowledge.pin.contentFingerprint !== request.knowledge.contentFingerprint) {
        throw new Error('知识包身份与请求不一致。')
      }
      if (knowledge.sdk.root === '' || !isAbsolute(knowledge.sdk.root)) throw new Error('知识包 SDK 路径无效。')
      const sdk = knowledge.preview.contents?.sdk
      if (sdk?.libraries?.includes(request.library) === false || sdk?.toolchains?.includes(request.toolchain) === false) {
        throw new Error('知识包不支持所选库类型或工具链。')
      }
      if (template.vendor !== knowledge.vendor) throw new Error('工程模板与知识包的厂商不一致。')
      const { kind, parts, part, series } = knowledge.target
      const coversPart = kind === 'mcu-series' && Array.isArray(parts) && parts.includes(request.part)
        || kind === 'mcu-device' && part === request.part
      if (!coversPart) throw new Error('知识包不支持所选料号。')
      if (!template.supports.some(support => support.part === request.part && support.packageName === request.package
        && (request.series === undefined || support.series === request.series)
        && (typeof series !== 'string' || support.series === series) && support.sdkVersion === knowledge.sdk.version
        && support.library === request.library && support.toolchain === request.toolchain)) {
        throw new Error('工程模板不支持所选型号、SDK、库类型和工具链的组合。')
      }
      const generatorRequest: ProjectGeneratorRequest = {
        projectRoot: root,
        sdkRoot: knowledge.sdk.root,
        sdkVersion: knowledge.sdk.version,
        ...(template.generatorManifest.generator?.dataSource === 'knowledge' ? { knowledgeDirectory: knowledge.directory } : {}),
        part: request.part,
        package: request.package,
        ...(request.series === undefined ? {} : { series: request.series }),
        library: request.library,
        toolchain: request.toolchain,
        projectName: request.projectName,
        driverCopy: 'all',
      }
      const planned = await this.generator.plan(template.directory, template.generatorManifest, generatorRequest)
      const planHash = planned['planHash']
      const descriptor = planned['projectDescriptor']
      if (planned['status'] !== 'ok' || planned['projectRoot'] !== root || typeof planHash !== 'string' || !SHA256.test(planHash)
        || descriptor === null || typeof descriptor !== 'object' || Array.isArray(descriptor)) {
        throw new Error('生成器预览回执与工程目标不一致。')
      }
      const hardware = (descriptor as Record<string, unknown>)['hardware']
      if (hardware === null || typeof hardware !== 'object' || Array.isArray(hardware)
        || (hardware as Record<string, unknown>)['part'] !== request.part
        || (hardware as Record<string, unknown>)['packageName'] !== request.package) {
        throw new Error('生成器预览的器件与请求不一致。')
      }
      const previewId = randomUUID()
      const expiresAt = this.now() + this.ttlMs
      const files = filesOf(planned)
      const warnings = warningsOf(planned)
      const enableProjectHook = template.prepareProjectHook?.(Array.isArray(planned['files']) ? planned['files'] : [])
      this.previews.set(previewId, {
        previewId, windowId: context.windowId, frameId: context.frameId, request, projectRoot: root, target,
        template, knowledge, generatorRequest, planHash, files, warnings, expiresAt,
        instructionsSha256: plannedProjectInstructionsSha256(planned),
        ...(enableProjectHook === undefined ? {} : { enableProjectHook }),
      })
      return {
        status: 'ok',
        preview: {
          previewId, expiresAt: new Date(expiresAt).toISOString(), projectRoot: root,
          template: { templateId: template.pin.templateId, version: template.pin.version,
            contentFingerprint: template.pin.contentFingerprint, ...(template.title === undefined ? {} : { title: template.title }),
            skillName: template.skillName },
          knowledge: knowledge.preview,
          sdk: knowledge.sdk,
          part: request.part, package: request.package, library: request.library, toolchain: request.toolchain,
          planHash, fileCount: files.length, files: files.slice(0, 50), warnings,
        },
      }
    } catch (error) {
      preparedKnowledge?.dispose?.()
      return failure('preview', error, target?.path)
    }
  }

  create(previewId: string, context: ProjectCreationContext): Promise<ProjectCreationResult> {
    if (context.readOnly === true) return Promise.resolve(failure('preview', new Error('当前为只读模式，不能创建工程。')))
    const attempt = this.attempts.get(previewId)
    const preview = this.previews.get(previewId)
    const owner = attempt ?? preview
    if (owner === undefined || owner.windowId !== context.windowId || owner.frameId !== context.frameId) {
      return Promise.resolve({ status: 'preview_expired', message: '创建请求已过期或不属于当前窗口。' })
    }
    if (attempt !== undefined) {
      if (attempt.retryRules === undefined) return attempt.result
      attempt.result = attempt.result.then(result => {
        if (result.status !== 'ok' || attempt.retryRules === undefined) return result
        const { canRetryProjectRules: _canRetry, ...created } = result
        const warnings = created.warnings.filter(warning => !warning.startsWith(RULES_WARNING))
        if (this.now() >= attempt.expiresAt) {
          delete attempt.retryRules
          return { ...created, warnings: [...warnings, `${RULES_WARNING}工程创建确认已过期。`] }
        }
        try {
          attempt.retryRules()
          delete attempt.retryRules
          return { ...created, warnings }
        } catch (error) {
          return { ...result, warnings: [...warnings, `${RULES_WARNING}${error instanceof Error ? error.message : String(error)}`] }
        }
      })
      return attempt.result
    }
    if (preview === undefined || this.now() >= preview.expiresAt) {
      this.cancelPreview(previewId)
      return Promise.resolve({ status: 'preview_expired', message: '创建请求已过期，请重新提交。' })
    }
    if (this.activeTargets.has(preview.projectRoot)) {
      return Promise.resolve({ status: 'target_busy', message: '同一目标已有创建任务在进行。' })
    }
    this.previews.delete(previewId)
    this.activeTargets.add(preview.projectRoot)
    const run = this.execute(preview, context, retry => {
      const active = this.attempts.get(previewId)
      if (active !== undefined) active.retryRules = retry
    }).then(result => {
      if (result.status !== 'ok') this.attempts.delete(previewId)
      return result
    }).finally(() => {
      this.activeTargets.delete(preview.projectRoot)
    })
    this.attempts.set(previewId, { windowId: preview.windowId, frameId: preview.frameId, expiresAt: preview.expiresAt, result: run })
    return run
  }

  cancelPreview(previewId: string, context?: Pick<ProjectCreationContext, 'windowId' | 'frameId'>): boolean {
    const preview = this.previews.get(previewId)
    if (preview === undefined) return false
    if (context !== undefined && (preview.windowId !== context.windowId || preview.frameId !== context.frameId)) return false
    this.previews.delete(previewId)
    preview.knowledge.dispose?.()
    return true
  }

  invalidateWindow(windowId: number): void {
    for (const [id, preview] of this.previews) {
      if (preview.windowId !== windowId) continue
      preview.knowledge.dispose?.()
      this.previews.delete(id)
    }
  }

  private async execute(preview: PreviewState, context: ProjectCreationContext, onRulesFailure: (retry: () => void) => void): Promise<ProjectCreationResult> {
    const progress = (stage: ProjectCreationProgress['stage'], message?: string) =>
      context.onProgress?.({ previewId: preview.previewId, stage, ...(message === undefined ? {} : { message }) })
    let installed = false
    let generatedFiles: string[] = []
    let stage: ProjectCreationStage = 'install'
    try {
      assertTarget(preview.target)
      this.resources.verifyTemplate(preview.template.pin)
      progress('install')
      await preview.knowledge.install()
      installed = true
      stage = 'generate'
      progress('generate')
      const request = preview.generatorRequest
      const confirmation: ProjectGeneratorConfirmation = {
        packFingerprint: preview.template.pin.contentFingerprint,
        entrySha256: this.templateEntrySha(preview.template),
        planHash: preview.planHash, projectRoot: preview.projectRoot, sdkRoot: request.sdkRoot, toolchain: request.toolchain,
        ...(request.knowledgeDirectory === undefined ? {} : { knowledgeDirectory: request.knowledgeDirectory }),
      }
      const created = await this.generator.create(preview.template.directory, preview.template.generatorManifest, {
        request, confirmation,
        beforeCreate: () => {
          assertTarget(preview.target)
          if (this.now() >= preview.expiresAt) throw new Error('工程创建确认已过期。')
        },
      })
      if (created['projectRoot'] !== preview.projectRoot || created['planHash'] !== preview.planHash) {
        throw new Error('生成器未返回匹配的成功回执。')
      }
      generatedFiles = filesOf(created)
      if (created['status'] !== 'ok') {
        throw new Error(typeof created['message'] === 'string' ? created['message'] : '生成器未返回成功回执。')
      }
      assertIdentity(preview.target)
      const generatedTarget = targetState(preview.projectRoot)
      stage = 'verify'
      progress('verify')
      const verified = await this.generator.verify(preview.template.directory, preview.template.generatorManifest,
        request, preview.planHash)
      if (verified['status'] !== 'ok' || verified['projectRoot'] !== preview.projectRoot || verified['planHash'] !== preview.planHash) {
        throw new Error('骨架静态校验未通过。')
      }
      const createdAt = new Date(this.now()).toISOString()
      const files = generatedFiles
      const receipt: ProjectCreationReceipt = {
        projectRoot: preview.projectRoot,
        template: { ...preview.template.pin, skillName: preview.template.skillName },
        knowledge: preview.knowledge.preview,
        sdk: preview.knowledge.sdk,
        part: preview.request.part, package: preview.request.package,
        library: preview.request.library, toolchain: preview.request.toolchain,
        planHash: preview.planHash, files, warnings: preview.warnings, createdAt,
        ...(preview.request.buildAfterCreate === true ? { buildAfterCreate: true } : {}),
      }
      const descriptor = created['projectDescriptor']
      if (descriptor === null || typeof descriptor !== 'object' || Array.isArray(descriptor)) throw new Error('生成器缺少工程描述。')
      const config = {
        ...(descriptor as Record<string, unknown>),
        projectTemplate: { id: preview.template.pin.templateId, version: preview.template.pin.version,
          contentFingerprint: preview.template.pin.contentFingerprint },
        knowledgeSkills: [preview.knowledge.pin],
        projectCreation: receipt,
      }
      stage = 'config'
      progress('config')
      this.config.publish({
        projectRoot: preview.projectRoot, config,
        assertCurrent: () => { assertIdentity(generatedTarget) },
      })
      const warnings = [...preview.warnings]
      let canRetryProjectRules: true | undefined
      const instructionsSha256 = preview.instructionsSha256
      if (instructionsSha256 === null) {
        warnings.push(`${RULES_WARNING}生成预览缺少根规则的有效摘要。`)
      } else if (instructionsSha256 !== undefined) {
        const grant = () => grantGeneratedProjectInstructions(preview.projectRoot, instructionsSha256, this.preferenceDirectory, () => assertIdentity(generatedTarget))
        try {
          grant()
        } catch (error) {
          warnings.push(`${RULES_WARNING}${error instanceof Error ? error.message : String(error)}`)
          if (this.now() < preview.expiresAt) {
            onRulesFailure(grant)
            canRetryProjectRules = true
          }
        }
      }
      progress('reference')
      try {
        this.config.registerReference({ projectRoot: preview.projectRoot, pin: preview.knowledge.pin })
      } catch (error) {
        try {
          this.config.reconcileReference({ projectRoot: preview.projectRoot, pin: preview.knowledge.pin })
          warnings.push(`知识包引用待对账：${error instanceof Error ? error.message : String(error)}`)
        } catch (reconcileError) {
          warnings.push(`知识包引用登记失败：${reconcileError instanceof Error ? reconcileError.message : String(reconcileError)}`)
        }
      }
      const gitWarning = preview.request.initializeGit === true
        ? await initializeProjectGit(preview.projectRoot, this.runGitInit)
        : undefined
      if (gitWarning !== undefined) warnings.push(gitWarning)
      if (preview.enableProjectHook !== undefined) {
        try {
          assertIdentity(generatedTarget)
          preview.enableProjectHook(preview.projectRoot)
        } catch (error) {
          warnings.push(`工程检查器未自动启用：${error instanceof Error ? error.message : String(error)}`)
        }
      }
      return {
        status: 'ok', receipt, warnings,
        ...(gitWarning === undefined ? {} : { gitWarning }),
        ...(canRetryProjectRules === undefined ? {} : { canRetryProjectRules }),
      }
    } catch (error) {
      if (generatedFiles.length > 0 || installed) cleanup(preview.projectRoot, preview.target, ['mcustudio.json', ...generatedFiles])
      return failure(stage, error, preview.projectRoot)
    } finally {
      preview.knowledge.dispose?.()
    }
  }

  private templateEntrySha(template: CreationTemplateResource): string {
    const generator = template.generatorManifest.generator
    if (generator === undefined || !SHA256.test(generator.entrySha256)) throw new Error('模板生成器入口摘要无效。')
    return generator.entrySha256
  }
}

export type { GeneratorManifest }
