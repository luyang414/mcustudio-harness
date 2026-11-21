/**
 * `mcu-kb-local-query/0.1` 的模型面契约与回执校验。
 *
 * 模型只看到 `RequestArguments`：Host 负责固定契约号、生成 `request_id`、解析资产与
 * 上下文、封装宿主信封并核对回执。任何模型侧多余字段都在启动子进程前被拒绝，
 * 与任务 1 入口的严格分支保持一致。
 */
export const LOCAL_QUERY_CONTRACT = 'mcu-kb-local-query/0.1'
export const QUERY_CONTRACT = 'mcu-kb-query/0.3'

export const KNOWLEDGE_OPERATIONS = ['context', 'facts', 'assess', 'evidence'] as const
export type KnowledgeOperation = typeof KNOWLEDGE_OPERATIONS[number]

export const KNOWLEDGE_SECTIONS = ['capabilities', 'pins', 'resources', 'clocks'] as const
export type KnowledgeSection = typeof KNOWLEDGE_SECTIONS[number]

export const KNOWLEDGE_PROFILES = ['hardware_config', 'sdk_mapping', 'pin_routing', 'adc_sampling'] as const
export type KnowledgeProfile = typeof KNOWLEDGE_PROFILES[number]

export const ASSESSMENT_SCOPES = ['package'] as const

/** 与任务 1 入口一致的限额；Host 在调用前自行核对，不把超限请求送进子进程。 */
export const MAX_REQUEST_BYTES = 64 * 1024
export const MAX_RECEIPT_BYTES = 256 * 1024
export const MAX_REQUEST_DEPTH = 16
export const MAX_COLLECTION_ITEMS = 128
export const MIN_PAGE_LIMIT = 1
export const MAX_PAGE_LIMIT = 64
/** 任务 1 入口的 `facts` 默认页大小。 */
export const DEFAULT_PAGE_LIMIT = 24
export const DEFAULT_KNOWLEDGE_TIMEOUT_MS = 30_000
export const MIN_KNOWLEDGE_TIMEOUT_MS = 1_000
export const MAX_KNOWLEDGE_TIMEOUT_MS = 120_000

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,159}$/u
const FINGERPRINT_PATTERN = /^sha256:[a-f0-9]{64}$/u
const SDK_FINGERPRINT_PATTERN = /^sha256-tree(?:-v1)?:[a-f0-9]{64}$/u
export const CONTEXT_REF_PATTERN = /^ctx_[a-f0-9]{32}$/u
export const CURSOR_PATTERN = /^page_[a-f0-9]{32}$/u
export const SNAPSHOT_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,159}$/u

const PROTOCOL_ERRORS = new Set([
  'invalid_request', 'context_unavailable', 'context_stale', 'target_ambiguous',
  'target_out_of_scope', 'instance_out_of_scope', 'assessment_input_missing',
  'assessment_profile_unavailable', 'cursor_invalid', 'evidence_out_of_scope',
])
const EXECUTION_ERRORS = new Set([
  'package_unavailable', 'package_corrupt', 'package_incompatible',
  'execution_profile_unavailable', 'cancelled', 'timeout', 'query_failed',
  'result_invalid',
])

/** 知识调用错误的稳定分类：模型看到 code，宿主据此决定是否只影响本次调用。 */
export type KnowledgeErrorCode =
  | 'knowledge_unavailable'
  | 'executor_unavailable'
  | 'project_unbound'
  | 'project_binding_invalid'
  | 'catalog_unavailable'
  | 'catalog_target_unavailable'
  | 'release_unavailable'
  | 'receipt_invalid'
  | 'turn_cancelled'
  | string

export class KnowledgeError extends Error {
  readonly code: KnowledgeErrorCode
  readonly detail: string

  constructor(code: KnowledgeErrorCode, detail: string) {
    super(`${code}: ${detail}`)
    this.name = 'KnowledgeError'
    this.code = code
    this.detail = detail
  }

  /** 工具结果文本：模型与历史都能读到同一分类。 */
  get toolMessage(): string {
    return `mcu_knowledge failed (${this.code}): ${this.detail}`
  }
}

/** 适配器退出码 → 知识错误分类；未知码按执行失败处理。 */
export function adapterErrorCode(code: unknown, exitCode: number): KnowledgeErrorCode {
  if (typeof code === 'string') {
    if (PROTOCOL_ERRORS.has(code) || EXECUTION_ERRORS.has(code)) return code
  }
  return exitCode === 2 ? 'invalid_request' : 'query_failed'
}

export interface QueryTarget {
  readonly vendor: string
  readonly family: string
  readonly part: string
  readonly package_definition_id: string
  readonly instance: string
  readonly silicon_revision?: string
}

/** 模型面目标：协议 `QueryTarget` 不含 `instance`，实例由宿主绑定决定。 */
export interface QueryTargetInput {
  readonly vendor: string
  readonly family: string
  readonly part: string
  readonly package_definition_id: string
  readonly silicon_revision?: string
}

export interface AssetRefValue {
  readonly id: string
  readonly version: string
  readonly content_fingerprint: string
}

export interface EvidenceRefValue {
  readonly kind: string
  readonly ref: string
}

export interface RequestArguments {
  readonly operation: KnowledgeOperation
  readonly source?: 'project' | 'catalog'
  readonly assessment_profile?: KnowledgeProfile
  readonly target?: QueryTargetInput
  readonly target_hint?: QueryTargetInput
  readonly hardware_ref?: AssetRefValue
  readonly context_ref?: string
  readonly instance_ref?: string
  readonly section?: KnowledgeSection
  readonly limit?: number
  readonly cursor?: string
  readonly include_evidence?: boolean
  readonly dma_assignment?: {
    readonly direction: 'rx' | 'tx'
    readonly channel: string
    readonly declared_occupied?: true
  }
  readonly assessment_scope?: 'package'
  readonly proposal?: Record<string, unknown>
  readonly evidence_ref?: EvidenceRefValue
}

const BRANCH_FIELDS: Readonly<Record<KnowledgeOperation, readonly string[]>> = {
  context: ['operation', 'source', 'assessment_profile', 'target', 'hardware_ref', 'target_hint'],
  facts: ['operation', 'context_ref', 'instance_ref', 'section', 'limit', 'cursor', 'dma_assignment', 'include_evidence'],
  assess: ['operation', 'context_ref', 'instance_ref', 'assessment_profile', 'assessment_scope', 'proposal'],
  evidence: ['operation', 'context_ref', 'evidence_ref'],
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function reject(message: string): never {
  throw new KnowledgeError('invalid_request', message)
}

function depthOf(value: unknown): number {
  if (Array.isArray(value)) return 1 + Math.max(0, ...value.map(depthOf))
  if (isRecord(value)) return 1 + Math.max(0, ...Object.values(value).map(depthOf))
  return 1
}

function largestCollection(value: unknown): number {
  if (Array.isArray(value)) return Math.max(value.length, ...value.map(largestCollection))
  if (isRecord(value)) return Math.max(Object.keys(value).length, ...Object.values(value).map(largestCollection))
  return 0
}

function identifier(value: unknown, label: string): string {
  if (typeof value !== 'string' || !ID_PATTERN.test(value)) reject(`${label} is not a valid identifier`)
  return value
}

function targetOf(value: unknown, label: string): QueryTargetInput {
  if (!isRecord(value)) reject(`${label} must be an object`)
  const allowed = ['vendor', 'family', 'part', 'package_definition_id', 'silicon_revision']
  const unknown = Object.keys(value).filter(key => !allowed.includes(key))
  if (unknown.length > 0) reject(`${label} has unknown fields: ${unknown.sort().join(', ')}`)
  const target: QueryTargetInput = {
    vendor: identifier(value['vendor'], `${label}.vendor`),
    family: identifier(value['family'], `${label}.family`),
    part: identifier(value['part'], `${label}.part`),
    package_definition_id: identifier(value['package_definition_id'], `${label}.package_definition_id`),
    ...(value['silicon_revision'] === undefined ? {} : { silicon_revision: identifier(value['silicon_revision'], `${label}.silicon_revision`) }),
  }
  return target
}

function assetRefOf(value: unknown, label: string): AssetRefValue {
  if (!isRecord(value)) reject(`${label} must be an object`)
  const unknown = Object.keys(value).filter(key => !['id', 'version', 'content_fingerprint'].includes(key))
  if (unknown.length > 0) reject(`${label} has unknown fields: ${unknown.sort().join(', ')}`)
  const id = identifier(value['id'], `${label}.id`)
  const version = value['version']
  if (typeof version !== 'string' || version.length === 0 || version.length > 64) reject(`${label}.version must be a non-empty string`)
  const fingerprint = value['content_fingerprint']
  if (typeof fingerprint !== 'string' || !FINGERPRINT_PATTERN.test(fingerprint)) reject(`${label}.content_fingerprint must be "sha256:<hex>"`)
  return { id, version, content_fingerprint: fingerprint }
}

function evidenceRefOf(value: unknown, label: string): EvidenceRefValue {
  if (!isRecord(value)) reject(`${label} must be an object`)
  const unknown = Object.keys(value).filter(key => !['kind', 'ref'].includes(key))
  if (unknown.length > 0) reject(`${label} has unknown fields: ${unknown.sort().join(', ')}`)
  return { kind: identifier(value['kind'], `${label}.kind`), ref: identifier(value['ref'], `${label}.ref`) }
}

/**
 * 校验并规范化模型参数（严格分支）。
 *
 * 与任务 1 入口的 `additionalProperties: false` 一致：未知字段、缺必填字段、跨分支字段
 * 都在这里被拒绝；判定提议只做对象形状检查，字段语义仍由判定 Schema 与执行器核对。
 */
export function parseRequestArguments(raw: unknown): RequestArguments {
  if (!isRecord(raw)) reject('arguments must be an object')
  const operation = raw['operation']
  if (typeof operation !== 'string' || !(KNOWLEDGE_OPERATIONS as readonly string[]).includes(operation)) {
    reject('operation must be context, facts, assess or evidence')
  }
  const branch = BRANCH_FIELDS[operation as KnowledgeOperation]
  const unknown = Object.keys(raw).filter(key => !branch.includes(key))
  if (unknown.length > 0) reject(`arguments for ${operation} have unknown fields: ${unknown.sort().join(', ')}`)
  const json = JSON.stringify(raw)
  if (Buffer.byteLength(json, 'utf8') > MAX_REQUEST_BYTES) reject(`arguments exceed ${MAX_REQUEST_BYTES} bytes`)
  if (depthOf(raw) > MAX_REQUEST_DEPTH) reject(`arguments exceed nesting depth ${MAX_REQUEST_DEPTH}`)
  if (largestCollection(raw) > MAX_COLLECTION_ITEMS) reject(`arguments exceed ${MAX_COLLECTION_ITEMS} collection items`)

  if (operation === 'context') {
    const source = raw['source']
    if (source !== 'project' && source !== 'catalog') reject('context.source must be project or catalog')
    const profile = raw['assessment_profile']
    if (profile !== undefined && !(KNOWLEDGE_PROFILES as readonly string[]).includes(profile as string)) {
      reject('assessment_profile is not a known profile')
    }
    if (source === 'catalog') {
      if (raw['target'] === undefined || raw['hardware_ref'] === undefined) reject('catalog context requires target and hardware_ref')
      if (raw['target_hint'] !== undefined) reject('catalog context must not carry target_hint')
    } else if (raw['target'] !== undefined || raw['hardware_ref'] !== undefined) {
      reject('project context must not carry target or hardware_ref')
    }
    return {
      operation: 'context',
      source,
      ...(profile === undefined ? {} : { assessment_profile: profile as KnowledgeProfile }),
      ...(raw['target'] === undefined ? {} : { target: targetOf(raw['target'], 'target') }),
      ...(raw['target_hint'] === undefined ? {} : { target_hint: targetOf(raw['target_hint'], 'target_hint') }),
      ...(raw['hardware_ref'] === undefined ? {} : { hardware_ref: assetRefOf(raw['hardware_ref'], 'hardware_ref') }),
    }
  }

  if (operation === 'facts') {
    const contextRef = raw['context_ref']
    if (typeof contextRef !== 'string' || !CONTEXT_REF_PATTERN.test(contextRef)) reject('context_ref is not a context handle')
    const section = raw['section']
    if (typeof section !== 'string' || !(KNOWLEDGE_SECTIONS as readonly string[]).includes(section)) {
      reject('section must be capabilities, pins, resources or clocks')
    }
    const limit = raw['limit']
    if (limit !== undefined && (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < MIN_PAGE_LIMIT || limit > MAX_PAGE_LIMIT)) {
      reject(`limit must be an integer between ${MIN_PAGE_LIMIT} and ${MAX_PAGE_LIMIT}`)
    }
    const cursor = raw['cursor']
    if (cursor !== undefined && (typeof cursor !== 'string' || !CURSOR_PATTERN.test(cursor))) reject('cursor is not a page cursor')
    if (cursor !== undefined && raw['limit'] !== undefined) {
      // 游标已绑定页大小；同时给出 limit 会让校验语义分叉。
      const page = raw['limit'] as number
      if (page < MIN_PAGE_LIMIT || page > MAX_PAGE_LIMIT) reject('limit is out of range')
    }
    const includeEvidence = raw['include_evidence']
    if (includeEvidence !== undefined && typeof includeEvidence !== 'boolean') reject('include_evidence must be a boolean')
    const dma = raw['dma_assignment']
    let dmaAssignment: RequestArguments['dma_assignment']
    if (dma !== undefined) {
      if (section !== 'resources' || limit !== undefined || cursor !== undefined) {
        reject('dma_assignment requires section resources without limit or cursor')
      }
      if (!isRecord(dma) || Object.keys(dma).some(key => !['direction', 'channel', 'declared_occupied'].includes(key))) {
        reject('dma_assignment only accepts direction, channel and declared_occupied')
      }
      const direction = dma['direction']
      if (direction !== 'rx' && direction !== 'tx') reject('dma_assignment.direction must be rx or tx')
      const occupied = dma['declared_occupied']
      if (occupied !== undefined && occupied !== true) reject('dma_assignment.declared_occupied must be true when supplied')
      dmaAssignment = { direction, channel: identifier(dma['channel'], 'dma_assignment.channel'),
        ...(occupied === true ? { declared_occupied: true as const } : {}) }
    }
    return {
      operation: 'facts',
      context_ref: contextRef,
      instance_ref: identifier(raw['instance_ref'], 'instance_ref'),
      section: section as KnowledgeSection,
      ...(limit === undefined ? {} : { limit: limit as number }),
      ...(cursor === undefined ? {} : { cursor: cursor as string }),
      ...(includeEvidence === undefined ? {} : { include_evidence: includeEvidence }),
      ...(dmaAssignment === undefined ? {} : { dma_assignment: dmaAssignment }),
    }
  }

  if (operation === 'assess') {
    const contextRef = raw['context_ref']
    if (typeof contextRef !== 'string' || !CONTEXT_REF_PATTERN.test(contextRef)) reject('context_ref is not a context handle')
    const profile = raw['assessment_profile']
    if (typeof profile !== 'string' || !(KNOWLEDGE_PROFILES as readonly string[]).includes(profile)) reject('assessment_profile is not a known profile')
    const scope = raw['assessment_scope']
    if (typeof scope !== 'string' || !(ASSESSMENT_SCOPES as readonly string[]).includes(scope)) reject('assessment_scope must be package')
    if (!isRecord(raw['proposal'])) reject('proposal must be an object')
    return {
      operation: 'assess',
      context_ref: contextRef,
      instance_ref: identifier(raw['instance_ref'], 'instance_ref'),
      assessment_profile: profile as KnowledgeProfile,
      assessment_scope: 'package',
      proposal: raw['proposal'],
    }
  }

  const contextRef = raw['context_ref']
  if (typeof contextRef !== 'string' || !CONTEXT_REF_PATTERN.test(contextRef)) reject('context_ref is not a context handle')
  return { operation: 'evidence', context_ref: contextRef, evidence_ref: evidenceRefOf(raw['evidence_ref'], 'evidence_ref') }
}

export interface AdapterReceipt {
  readonly contract: string
  readonly request_id: string
  readonly operation?: string
  readonly data?: Record<string, unknown>
  readonly error?: { readonly code?: unknown; readonly detail?: unknown; readonly missing_inputs?: unknown }
}

/**
 * 核对回执与本次调用相符：契约、`request_id`、操作，以及成功回执里的 `context_ref`。
 * 回执字节上限与任务 1 一致，超限按 `receipt_invalid` 拒绝。
 */
export function verifyAdapterReceipt(receipt: AdapterReceipt, request: { requestId: string; operation: KnowledgeOperation; contextRef: string | undefined }): void {
  if (receipt.contract !== LOCAL_QUERY_CONTRACT) {
    throw new KnowledgeError('receipt_invalid', `receipt contract is not ${LOCAL_QUERY_CONTRACT}`)
  }
  if (receipt.request_id !== request.requestId) {
    throw new KnowledgeError('receipt_invalid', 'receipt request_id does not match the invocation')
  }
  if (receipt.operation !== undefined && receipt.operation !== request.operation) {
    throw new KnowledgeError('receipt_invalid', `receipt operation ${receipt.operation} does not match ${request.operation}`)
  }
  const bytes = Buffer.byteLength(JSON.stringify(receipt), 'utf8')
  if (bytes > MAX_RECEIPT_BYTES) throw new KnowledgeError('receipt_invalid', `receipt is ${bytes} bytes; limit is ${MAX_RECEIPT_BYTES}`)
  if (receipt.error !== undefined) return
  if (receipt.operation === undefined) throw new KnowledgeError('receipt_invalid', 'receipt is missing the operation')
  if (!isRecord(receipt.data)) throw new KnowledgeError('receipt_invalid', 'receipt is missing data')
  if (request.contextRef !== undefined && receipt.data['context_ref'] !== request.contextRef) {
    throw new KnowledgeError('receipt_invalid', 'receipt context_ref does not match the bound context')
  }
}

/** 模型面工具参数：只暴露 `RequestArguments` 的领域字段。 */
export const KNOWLEDGE_TOOL_PARAMETERS = {
  type: 'object',
  properties: {
    operation: { type: 'string', enum: [...KNOWLEDGE_OPERATIONS], description: 'context 建立绑定；facts 取事实投影；assess 提交配置判定；evidence 回查已返回的证据引用。' },
    source: { type: 'string', enum: ['project', 'catalog'], description: 'context 专用：使用工程固定版本或用户显式选择的本地包。' },
    assessment_profile: { type: 'string', enum: [...KNOWLEDGE_PROFILES], description: 'context 固定 Profile 或 assess 使用的 Profile。' },
    target: {
      type: 'object',
      description: '目录模式的器件与封装目标；实例由宿主绑定。',
      properties: {
        vendor: { type: 'string' }, family: { type: 'string' }, part: { type: 'string' },
        package_definition_id: { type: 'string' }, silicon_revision: { type: 'string' },
      },
      required: ['vendor', 'family', 'part', 'package_definition_id'],
      additionalProperties: false,
    },
    target_hint: { type: 'object', description: '工程模式可选的目标提示；与宿主生效目标不符时按 target_out_of_scope 拒绝。' },
    hardware_ref: { type: 'object', description: '目录模式的知识包固定引用；必须等于绑定 release 的 package。' },
    context_ref: { type: 'string', pattern: '^ctx_[a-f0-9]{32}$', description: 'context 返回的上下文句柄。' },
    instance_ref: { type: 'string', description: '从同一 context 回执的 data.instance_ref 原样复制，不能用外设显示名代替。' },
    section: { type: 'string', enum: [...KNOWLEDGE_SECTIONS], description: 'facts 投影分区。' },
    include_evidence: { type: 'boolean', description: '仅 facts。需要资料依据时传 true，回执直接附出处定位 evidence_locations。' },
    dma_assignment: {
      type: 'object', additionalProperties: false, required: ['direction', 'channel'],
      description: '仅 facts/resources。核对当前实例的指定 DMA 通道，省略 limit 和 cursor。',
      properties: {
        direction: { type: 'string', enum: ['rx', 'tx'] },
        channel: { type: 'string', description: '通道原名或知识包 ID，例如 DMA1_Channel2。' },
        declared_occupied: { type: 'boolean', const: true, description: '用户明确说该通道已占用时传 true。' },
      },
    },
    limit: { type: 'integer', minimum: MIN_PAGE_LIMIT, maximum: MAX_PAGE_LIMIT },
    cursor: { type: 'string', pattern: '^page_[a-f0-9]{32}$', description: '上一页返回的 next_cursor。' },
    assessment_scope: { type: 'string', enum: [...ASSESSMENT_SCOPES], description: 'assess 必填，当前使用 package。' },
    proposal: { type: 'object', description: 'assess 按 Profile 接收类型化提议。组织 USART 参数前用 read_skill 读取 mcu-peripheral-config 的 references/configuration-model.md。' },
    evidence_ref: { type: 'object', description: 'evidence 只接收 context_ref 和先前回执中的 {kind, ref}，不接收 instance_ref。' },
  },
  required: ['operation'],
  additionalProperties: false,
} as const

export { FINGERPRINT_PATTERN, SDK_FINGERPRINT_PATTERN, ID_PATTERN }
