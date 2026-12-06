/**
 * 只读硬件视图数据读取与知识包体检。
 *
 * 只读取已安装知识包中由 manifest 声明并校验过的 JSON；不执行 query.cjs，
 * 不依赖 AI 会话，也不在读取层做任何写入。首版不设 DTO 缓存：每次读取都
 * 重新校验实际解析的字节，避免 `pins.json` 被替换但 manifest 未变时返回旧图。
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { ProjectSkillFile, ProjectSkillManifest } from './project-skills.js'
import type { KnowledgeReferencePin, KnowledgeSkillEntry, KnowledgeSkillStore } from './skill-store.js'
import { readVerifiedSkillText } from './source-tools.js'
import { activePath, resolveClock, validateClockValues } from './clock-resolve.generated.js'

export type PinKind = 'gpio' | 'power' | 'ground' | 'nc' | 'reserved'
export type ParameterType = 'enum' | 'integer' | 'boolean' | 'string' | 'table' | 'list'

export interface PinFunctionView {
  readonly signal: string
  readonly value: string
  readonly af?: number
  readonly shareGroup?: string
}

export interface PinViewItem {
  readonly number: number
  readonly pad: string
  readonly port?: string
  readonly kind: PinKind
  readonly side: 'left' | 'right' | 'top' | 'bottom'
  readonly functions: readonly PinFunctionView[]
}

export interface PinViewData {
  readonly pack: { readonly skillId: string; readonly version: string; readonly fingerprint: string; readonly distribution: string }
  readonly device: { readonly part: string; readonly package: string }
  readonly pins: readonly PinViewItem[]
}

export interface PeripheralParameterView {
  readonly key: string
  readonly label: string
  readonly type: ParameterType
  readonly defaultValue: unknown
  readonly overrideValue?: unknown
  readonly effectiveValue: unknown
  readonly valueSource: 'template' | 'override' | 'project' | 'unknown'
  readonly removed: boolean
  readonly group?: string
  readonly unit?: string
  readonly options?: readonly { readonly value: string; readonly label: string }[]
}

export interface PeripheralModuleView {
  readonly key: string
  readonly label: string
  readonly parameters: readonly PeripheralParameterView[]
}

export interface PeripheralInstanceView {
  readonly name: string
  readonly ipType: string
  readonly profile: string
  readonly rccSource: string
  readonly modules: readonly PeripheralModuleView[]
}

export interface PeripheralViewData {
  readonly pack: { readonly skillId: string; readonly version: string; readonly fingerprint: string }
  readonly instances: readonly PeripheralInstanceView[]
}

export interface ClockNodeOptionView {
  readonly value: string | number
  readonly label: string
  readonly source?: string
  readonly factor?: number
  readonly hz?: number
  readonly bit?: number
  readonly reserved?: boolean
}

export interface ClockNodeView {
  readonly id: string
  readonly kind: string
  readonly label: string
  /** Kept for the current renderer bridge; equals inid for single-input nodes. */
  readonly parent?: string
  readonly formula?: string
  readonly inid?: string
  readonly control?: string
  readonly field?: string
  readonly fixedFactor?: number
  readonly fixedHz?: number
  readonly mode?: string
  readonly options?: readonly ClockNodeOptionView[]
  readonly limits?: Readonly<Record<string, unknown>>
  readonly constraints?: Readonly<Record<string, unknown>>
}

export interface ClockSelectionView {
  readonly instance: string
  readonly consumerPath: readonly string[]
  readonly activePath: readonly string[] | null
  readonly values: Readonly<Record<string, number | null>>
}

export interface ClockViewData {
  readonly pack: { readonly skillId: string; readonly version: string; readonly fingerprint: string }
  readonly nodes: readonly ClockNodeView[]
  readonly layout?: { readonly trunk: string; readonly buses?: readonly string[] }
  readonly formulas: Readonly<Record<string, string>>
  readonly inputs: Readonly<Record<string, string | number>>
  readonly values: Readonly<Record<string, number | null>>
  readonly valid: Readonly<Record<string, boolean | null>>
  readonly sourceConflicts: Readonly<Record<string, string>>
  readonly selected: ClockSelectionView | null
  readonly paths: readonly ClockSelectionView[]
}

export interface KnowledgePackCheck {
  readonly id: string
  readonly status: 'pass' | 'warn' | 'fail'
  readonly detail: string
}

export interface KnowledgePackHealth {
  readonly status: 'ok' | 'warning' | 'error'
  readonly checks: readonly KnowledgePackCheck[]
  readonly counts: {
    readonly pins: number
    readonly gpioPins: number
    readonly instances: number
    readonly clockConsumers: number
  }
  readonly gaps: readonly string[]
}

export interface ClockConfig {
  readonly format: 'mcu-clock-config/1'
  readonly part: string
  readonly packageName: string
  readonly values: Readonly<Record<string, string | number>>
}

export type ClockInputs = ClockConfig

export interface KnowledgeViewOptions {
  readonly part: string
  readonly packageName: string
  readonly instance?: string
  readonly clockInputs?: ClockConfig
}

export interface KnowledgeViewSource {
  readonly directory: string
  readonly manifest: ProjectSkillManifest
}

export interface KnowledgeViews {
  readonly pin: PinViewData
  readonly peripheral: PeripheralViewData
  readonly clock: ClockViewData
  readonly health: KnowledgePackHealth
}

export class KnowledgeViewError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'KnowledgeViewError'
  }
}

const DATA_ROOTS = ['references/knowledge', 'data'] as const
const PARAMETER_TYPES = new Set<ParameterType>(['enum', 'integer', 'boolean', 'string', 'table', 'list'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

function asArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined
}

function fileByPath(manifest: ProjectSkillManifest, path: string): ProjectSkillFile | undefined {
  return manifest.files.find(file => file.path === path)
}

function findDataPath(manifest: ProjectSkillManifest, suffix: string): string | undefined {
  for (const root of DATA_ROOTS) {
    const path = `${root}/${suffix}`
    if (fileByPath(manifest, path) !== undefined) return path
  }
  return undefined
}

function findDevicePath(manifest: ProjectSkillManifest, part: string, file: string): string | undefined {
  return findDataPath(manifest, `devices/${part}/${file}`)
}

function findClockPath(manifest: ProjectSkillManifest): string | undefined {
  return findDataPath(manifest, 'clock.json')
}

function findParametersPath(manifest: ProjectSkillManifest, ipType: string): string | undefined {
  return findDataPath(manifest, `ips/${ipType}/parameters.json`)
}

function readVerifiedText(source: KnowledgeViewSource, path: string): string {
  const file = fileByPath(source.manifest, path)
  if (file === undefined) throw new KnowledgeViewError('view_file_missing', `manifest has no file: ${path}`)
  let buffer: Buffer
  try {
    buffer = readFileSync(join(source.directory, ...path.split('/')))
  } catch (error) {
    throw new KnowledgeViewError('view_file_missing', `${path} is not readable: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (buffer.byteLength !== file.bytes) {
    throw new KnowledgeViewError('view_file_invalid', `${path} size changed after verification`)
  }
  const digest = createHash('sha256').update(buffer).digest('hex')
  if (digest !== file.sha256) {
    throw new KnowledgeViewError('view_file_invalid', `${path} digest changed after verification`)
  }
  return buffer.toString('utf8')
}

function readVerifiedJson<T>(source: KnowledgeViewSource, path: string): T {
  try {
    return JSON.parse(readVerifiedText(source, path)) as T
  } catch (error) {
    if (error instanceof KnowledgeViewError) throw error
    throw new KnowledgeViewError('view_json_invalid', `${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function classifyPin(pad: string, port: string | undefined, functions: readonly PinFunctionView[]): PinKind {
  const upper = pad.toUpperCase()
  if (upper.startsWith('VSS')) return 'ground'
  if (upper.startsWith('VCC') || upper.startsWith('VDD') || upper.startsWith('VBAT') || upper.startsWith('VREF')) return 'power'
  if (upper.startsWith('NC')) return 'nc'
  if (upper.startsWith('RES')) return 'reserved'
  return port !== undefined || functions.length > 0 ? 'gpio' : 'nc'
}

function sideFor(number: number, total: number): PinViewItem['side'] {
  if (total <= 0) return 'left'
  const quarter = Math.ceil(total / 4)
  if (number <= quarter) return 'left'
  if (number <= quarter * 2) return 'bottom'
  if (number <= quarter * 3) return 'right'
  return 'top'
}

function normalizeFunction(value: unknown): PinFunctionView | undefined {
  if (!isRecord(value)) return undefined
  const signal = asString(value['signal'])
  const rawValue = asString(value['value'])
  if (signal === undefined || rawValue === undefined) return undefined
  const af = asNumber(value['af'])
  const shareGroup = asString(value['shareGroup'])
  return {
    signal,
    value: rawValue,
    ...(af === undefined ? {} : { af }),
    ...(shareGroup === undefined ? {} : { shareGroup }),
  }
}

/** 读取知识包内某个料号的封装名；只用于候选提示，执行仍走完整校验。 */
export function readDevicePackage(source: KnowledgeViewSource, part: string): string | undefined {
  const pinsPath = findDevicePath(source.manifest, part, 'pins.json')
  if (pinsPath === undefined) return undefined
  const raw = readVerifiedJson<Record<string, unknown>>(source, pinsPath)
  return asString(raw['package'])
}

function readPins(source: KnowledgeViewSource, options: Pick<KnowledgeViewOptions, 'part' | 'packageName'>): { data: PinViewData; issues: string[]; gpioPins: number } {
  const pinsPath = findDevicePath(source.manifest, options.part, 'pins.json')
  if (pinsPath === undefined) throw new KnowledgeViewError('view_file_missing', `pins.json is not declared for ${options.part}`)
  const raw = readVerifiedJson<unknown>(source, pinsPath)
  if (!isRecord(raw)) throw new KnowledgeViewError('view_json_invalid', 'pins.json must be an object')
  const packageName = asString(raw['package'])
  if (packageName === undefined) throw new KnowledgeViewError('view_json_invalid', 'pins.json.package is missing')
  if (packageName !== options.packageName) {
    throw new KnowledgeViewError('view_package_mismatch', `pins.json package is ${packageName}, expected ${options.packageName}`)
  }
  const rawPins = asArray(raw['pins'])
  if (rawPins === undefined) throw new KnowledgeViewError('view_json_invalid', 'pins.json.pins is not an array')
  const pins: PinViewItem[] = []
  const issues: string[] = []
  for (const [index, value] of rawPins.entries()) {
    if (!isRecord(value)) {
      issues.push(`pins[${index}] is not an object`)
      continue
    }
    const number = asNumber(value['number'])
    const pad = asString(value['pad'])
    const port = asString(value['port'])
    if (number === undefined || !Number.isSafeInteger(number) || number < 1 || pad === undefined) {
      issues.push(`pins[${index}] has invalid number/pad`)
      continue
    }
    const functions = (asArray(value['functions']) ?? [])
      .map(normalizeFunction)
      .filter((item): item is PinFunctionView => item !== undefined)
    pins.push({
      number,
      pad,
      ...(port === undefined ? {} : { port }),
      kind: classifyPin(pad, port, functions),
      side: sideFor(number, rawPins.length),
      functions,
    })
  }
  const gpioPins = pins.filter(pin => pin.kind === 'gpio').length
  const pinData: PinViewData = {
    pack: {
      skillId: source.manifest.skill_id,
      version: source.manifest.version,
      fingerprint: source.manifest.content_fingerprint,
      distribution: source.manifest.distribution ?? 'unknown',
    },
    device: { part: options.part, package: packageName },
    pins,
  }
  return { data: pinData, issues, gpioPins }
}

function normalizeParameterType(value: unknown): ParameterType {
  return typeof value === 'string' && PARAMETER_TYPES.has(value as ParameterType) ? value as ParameterType : 'string'
}

function normalizeOptions(value: unknown): { readonly value: string; readonly label: string }[] | undefined {
  const rows = asArray(value)
  if (rows === undefined) return undefined
  const result: { value: string; label: string }[] = []
  for (const row of rows) {
    if (!isRecord(row)) continue
    const optionValue = row['value']
    if (typeof optionValue !== 'string' && typeof optionValue !== 'number') continue
    result.push({ value: String(optionValue), label: asString(row['label']) ?? String(optionValue) })
  }
  return result.length > 0 ? result : undefined
}

function parameterKeyList(value: unknown): Set<string> {
  const rows = asArray(value)
  return new Set((rows ?? []).filter((item): item is string => typeof item === 'string'))
}

function parameterOverrides(value: unknown): Record<string, Record<string, unknown>> {
  const record = asRecord(value)
  if (record === undefined) return {}
  const result: Record<string, Record<string, unknown>> = {}
  for (const [key, item] of Object.entries(record)) {
    const definition = asRecord(item)
    if (definition !== undefined) result[key] = definition
  }
  return result
}

function buildModule(
  moduleKey: string,
  moduleValue: unknown,
  removed: ReadonlySet<string>,
  overrides: Readonly<Record<string, Record<string, unknown>>>,
): PeripheralModuleView {
  const module = asRecord(moduleValue)
  const parameters: PeripheralParameterView[] = []
  const entries: { key: string; definition: Record<string, unknown>; group?: string }[] = []
  const direct = asRecord(module?.['parameters'])
  if (direct !== undefined) {
    for (const [key, value] of Object.entries(direct)) {
      const definition = asRecord(value) ?? { type: typeof value === 'string' ? 'string' : 'unknown', templateInitial: value }
      entries.push({ key, definition, ...(asString(module?.['label']) === undefined ? {} : { group: asString(module?.['label'])! }) })
    }
  }
  const groups = asRecord(module?.['groups'])
  if (groups !== undefined) {
    for (const [groupKey, groupValue] of Object.entries(groups)) {
      const group = asRecord(groupValue)
      const groupParameters = asRecord(group?.['parameters'])
      if (groupParameters === undefined) continue
      const groupLabel = asString(group?.['label']) ?? groupKey
      for (const [key, value] of Object.entries(groupParameters)) {
        const definition = asRecord(value) ?? { type: typeof value === 'string' ? 'string' : 'unknown', templateInitial: value }
        entries.push({ key, definition, group: groupLabel })
      }
    }
  }
  for (const entry of entries) {
    const base = entry.definition
    const override = overrides[entry.key]
    const hasOverride = override !== undefined
    const defaultValue = base['templateInitial']
    const overrideValue = override?.['templateInitial']
    const effectiveValue = override !== undefined && Object.hasOwn(override, 'templateInitial') ? override['templateInitial'] : defaultValue
    const options = normalizeOptions(override?.['options']) ?? normalizeOptions(base['options'])
    const unit = asString(override?.['unit']) ?? asString(base['unit'])
    parameters.push({
      key: entry.key,
      label: asString(override?.['label']) ?? asString(base['label']) ?? entry.key,
      type: normalizeParameterType(override?.['type'] ?? base['type']),
      defaultValue,
      ...(overrideValue === undefined ? {} : { overrideValue }),
      effectiveValue,
      valueSource: hasOverride ? 'override' : defaultValue === undefined ? 'unknown' : 'template',
      removed: removed.has(entry.key),
      ...(entry.group === undefined ? {} : { group: entry.group }),
      ...(unit === undefined ? {} : { unit }),
      ...(options === undefined ? {} : { options }),
    })
  }
  return {
    key: moduleKey,
    label: asString(module?.['label']) ?? moduleKey,
    parameters,
  }
}

function readPeripheral(source: KnowledgeViewSource, options: KnowledgeViewOptions): { data: PeripheralViewData; issues: string[]; instanceCount: number } {
  const ipsPath = findDevicePath(source.manifest, options.part, 'ips.json')
  if (ipsPath === undefined) throw new KnowledgeViewError('view_file_missing', `ips.json is not declared for ${options.part}`)
  const raw = readVerifiedJson<Record<string, unknown>>(source, ipsPath)
  const rawInstances = asRecord(raw['instances'])
  if (rawInstances === undefined) throw new KnowledgeViewError('view_json_invalid', 'ips.json.instances is missing')
  const parameterCache = new Map<string, Record<string, unknown>>()
  const profileCache = new Map<string, Record<string, unknown>>()
  const instances: PeripheralInstanceView[] = []
  const issues: string[] = []
  for (const [name, rawInstance] of Object.entries(rawInstances)) {
    if (!isRecord(rawInstance)) {
      issues.push(`${name}: instance is not an object`)
      continue
    }
    const ipType = asString(rawInstance['ipType'])
    const profile = asString(rawInstance['profile'])
    const rcc = asRecord(rawInstance['rcc'])
    const rccSource = asString(rcc?.['source'])
    if (ipType === undefined || profile === undefined || rccSource === undefined) {
      issues.push(`${name}: missing ipType/profile/rcc.source`)
      continue
    }
    const parametersPath = findParametersPath(source.manifest, ipType)
    if (parametersPath === undefined) {
      issues.push(`${name}: parameters.json is missing for ${ipType}`)
      continue
    }
    let parameters = parameterCache.get(parametersPath)
    if (parameters === undefined) {
      parameters = readVerifiedJson<Record<string, unknown>>(source, parametersPath)
      parameterCache.set(parametersPath, parameters)
    }
    const profiles = asRecord(parameters['profiles'])
    const profileEntry = profiles?.[profile]
    if (!isRecord(profileEntry)) {
      issues.push(`${name}: profile ${profile} is missing in ${parametersPath}`)
      continue
    }
    let profileDoc: Record<string, unknown> = profileEntry
    if (typeof profileEntry['path'] === 'string') {
      const profilePath = join(dirname(parametersPath), profileEntry['path']).replaceAll('\\', '/')
      if (fileByPath(source.manifest, profilePath) === undefined) {
        issues.push(`${name}: profile file ${profilePath} is not declared`)
        continue
      }
      let cached = profileCache.get(profilePath)
      if (cached === undefined) {
        cached = readVerifiedJson<Record<string, unknown>>(source, profilePath)
        profileCache.set(profilePath, cached)
      }
      profileDoc = cached
    }
    const modules = asRecord(profileDoc['modules'])
    if (modules === undefined) {
      issues.push(`${name}: profile ${profile} has no modules`)
      continue
    }
    const order = asArray(profileDoc['moduleOrder'])?.filter((item): item is string => typeof item === 'string')
      ?? Object.keys(modules)
    const missingModules = order.filter(key => modules[key] === undefined)
    if (missingModules.length > 0) issues.push(`${name}: profile modules missing: ${missingModules.join(', ')}`)
    const removed = parameterKeyList(rawInstance['removedParameters'])
    const overrides = parameterOverrides(rawInstance['parameterOverrides'])
    const moduleViews = order
      .filter(key => modules[key] !== undefined)
      .map(key => buildModule(key, modules[key], removed, overrides))
    instances.push({
      name,
      ipType,
      profile,
      rccSource,
      modules: moduleViews,
    })
  }
  return {
    data: {
      pack: { skillId: source.manifest.skill_id, version: source.manifest.version, fingerprint: source.manifest.content_fingerprint },
      instances,
    },
    issues,
    instanceCount: Object.keys(rawInstances).length,
  }
}

function clockOptionView(value: unknown): ClockNodeOptionView | undefined {
  if (!isRecord(value)) return undefined
  const rawValue = value['value']
  if (typeof rawValue !== 'string' && typeof rawValue !== 'number') return undefined
  const label = asString(value['label']) ?? String(rawValue)
  const source = asString(value['source'])
  const factor = asNumber(value['factor'])
  const hz = asNumber(value['hz'])
  const bit = asNumber(value['bit'])
  return {
    value: rawValue,
    label,
    ...(source === undefined ? {} : { source }),
    ...(factor === undefined ? {} : { factor }),
    ...(hz === undefined ? {} : { hz }),
    ...(bit === undefined ? {} : { bit }),
    ...(value['reserved'] === true ? { reserved: true } : {}),
  }
}

function clockNodeView(value: unknown): ClockNodeView | undefined {
  if (!isRecord(value) || typeof value['id'] !== 'string') return undefined
  const id = value['id']
  const inid = asString(value['inid'])
  const formula = asString(value['formula'])
  const control = asString(value['control'])
  const field = asString(value['field'])
  const fixedFactor = asNumber(value['fixedFactor'])
  const fixedHz = asNumber(value['fixedHz'])
  const mode = asString(value['mode'])
  const options = Array.isArray(value['options'])
    ? value['options'].map(clockOptionView).filter((option): option is ClockNodeOptionView => option !== undefined)
    : undefined
  return {
    id,
    kind: asString(value['kind']) ?? 'unknown',
    label: asString(value['label']) ?? id,
    ...(inid === undefined ? {} : { parent: inid, inid }),
    ...(formula === undefined ? {} : { formula }),
    ...(control === undefined ? {} : { control }),
    ...(field === undefined ? {} : { field }),
    ...(fixedFactor === undefined ? {} : { fixedFactor }),
    ...(fixedHz === undefined ? {} : { fixedHz }),
    ...(mode === undefined ? {} : { mode }),
    ...(options === undefined ? {} : { options }),
    ...(isRecord(value['limits']) ? { limits: value['limits'] } : {}),
    ...(isRecord(value['constraints']) ? { constraints: value['constraints'] } : {}),
  }
}

function readClock(
  source: KnowledgeViewSource,
  options: KnowledgeViewOptions,
  instanceNames: readonly string[],
): { data: ClockViewData; issues: string[]; consumerCount: number } {
  const clockPath = findClockPath(source.manifest)
  if (clockPath === undefined) throw new KnowledgeViewError('view_file_missing', 'clock.json is not declared')
  const raw = readVerifiedJson<Record<string, unknown>>(source, clockPath)
  if (raw['format'] !== 'mcu-clock-tree/1') {
    throw new KnowledgeViewError('view_json_invalid', 'clock.json must use mcu-clock-tree/1')
  }
  const rawNodes = asArray(raw['nodes'])
  const consumerPaths = raw['consumerPaths'] === undefined ? {} : asRecord(raw['consumerPaths'])
  if (rawNodes === undefined || consumerPaths === undefined) {
    throw new KnowledgeViewError('view_json_invalid', 'clock.json needs a nodes array and an object for any declared consumerPaths')
  }
  const nodes: ClockNodeView[] = []
  const issues: string[] = []
  for (const value of rawNodes) {
    const node = clockNodeView(value)
    if (node === undefined) {
      issues.push('clock node is not an object with a string id')
      continue
    }
    nodes.push(node)
  }
  const nodeIds = new Set(nodes.map(node => node.id))
  const rawLayout = asRecord(raw['layout'])
  const trunk = asString(rawLayout?.['trunk'])
  const buses = asArray(rawLayout?.['buses'])?.filter((id): id is string => typeof id === 'string' && nodeIds.has(id))
  const layout = trunk !== undefined && nodeIds.has(trunk)
    ? { trunk, ...(buses === undefined ? {} : { buses }) }
    : undefined
  const pathMap = new Map<string, readonly string[]>()
  for (const [key, value] of Object.entries(consumerPaths)) {
    const rows = asArray(value)
    if (rows === undefined || rows.some(item => typeof item !== 'string')) {
      issues.push(`consumerPaths.${key} is not a string array`)
      continue
    }
    const rowNodes = rows as string[]
    if (rowNodes.length === 0) issues.push(`consumerPaths.${key} is empty`)
    for (const node of rowNodes) {
      if (!nodeIds.has(node)) issues.push(`consumerPaths.${key} node ${node} is missing`)
    }
    pathMap.set(key, rowNodes)
  }
  if (options.clockInputs !== undefined) {
    const valueIssues = validateClockValues(raw, options.clockInputs)
    if (valueIssues.length > 0) issues.push(`clock.values: ${valueIssues.join(', ')}`)
  }
  const inputs = options.clockInputs?.values ?? {}
  const resolved = resolveClock(raw, inputs) as Record<string, {
    readonly hz?: number | null
    valid: boolean | null
    sourceConflict?: string
  }>
  const values: Record<string, number | null> = Object.fromEntries(
    Object.entries(resolved).map(([id, result]) => [id, result.hz ?? null]),
  )
  const valid: Record<string, boolean | null> = Object.fromEntries(
    Object.entries(resolved).map(([id, result]) => [id, result.valid]),
  )
  const sourceConflicts: Record<string, string> = Object.fromEntries(
    Object.entries(resolved).flatMap(([id, result]) =>
      result.sourceConflict === undefined ? [] : [[id, result.sourceConflict]],
    ),
  )
  const names = new Set(instanceNames.length === 0 ? pathMap.keys() : instanceNames)
  if (options.instance !== undefined) names.add(options.instance)
  const paths: ClockSelectionView[] = []
  for (const instance of names) {
    const consumerPath = pathMap.get(instance) ?? pathMap.get(instance.replace(/\d+$/u, ''))
    const nodeId = consumerPath?.at(-1)
    if (consumerPath === undefined || nodeId === undefined) {
      issues.push(`${instance}: no consumerPath`)
      continue
    }
    paths.push({ instance, consumerPath, activePath: activePath(raw, inputs, nodeId), values })
  }
  const selected = options.instance === undefined
    ? paths[0] ?? null
    : paths.find(path => path.instance === options.instance) ?? null
  return {
    data: {
      pack: { skillId: source.manifest.skill_id, version: source.manifest.version, fingerprint: source.manifest.content_fingerprint },
      nodes,
      ...(layout === undefined ? {} : { layout }),
      formulas: {},
      inputs,
      values,
      valid,
      sourceConflicts,
      selected,
      paths,
    },
    issues,
    consumerCount: pathMap.size,
  }
}
function check(id: string, ok: boolean, detail: string): KnowledgePackCheck {
  return { id, status: ok ? 'pass' : 'fail', detail }
}

function warn(id: string, detail: string): KnowledgePackCheck {
  return { id, status: 'warn', detail }
}

function pinChecks(pin: PinViewData, expectedPackage: string, pins: readonly PinViewItem[], gpioPins: number): KnowledgePackCheck[] {
  const checks: KnowledgePackCheck[] = []
  const packageMatch = /(\d+)$/u.exec(expectedPackage)
  const expectedCount = packageMatch === null ? undefined : Number(packageMatch[1])
  checks.push(check('pins.package', pin.device.package === expectedPackage, `package ${pin.device.package}`))
  checks.push(check('pins.count', expectedCount === undefined || pins.length === expectedCount,
    expectedCount === undefined ? `pins ${pins.length}` : `pins ${pins.length}/${expectedCount}`))
  const numbers = pins.map(item => item.number)
  const unique = new Set(numbers).size === numbers.length
  const contiguous = expectedCount === undefined
    ? numbers.every((value, index) => value === index + 1)
    : numbers.length === expectedCount && numbers.every((value, index) => value === index + 1)
  checks.push(check('pins.number', unique && contiguous, unique ? 'pin numbers unique' : 'duplicate pin number'))
  const badGpio = pins.filter(item => item.kind === 'gpio' && item.port === undefined)
  checks.push(check('pins.gpio', badGpio.length === 0, badGpio.length === 0 ? `${gpioPins} GPIO pins` : `GPIO without port: ${badGpio.map(item => item.pad).join(', ')}`))
  const badNonGpio = pins.filter(item => item.kind !== 'gpio' && (item.port !== undefined || item.functions.length > 0))
  checks.push(badNonGpio.length === 0
    ? check('pins.power', true, 'power/ground pins have no GPIO data')
    : warn('pins.power', `unexpected GPIO data on ${badNonGpio.map(item => item.pad).join(', ')}`))
  return checks
}

function peripheralChecks(instances: readonly PeripheralInstanceView[], issues: readonly string[]): KnowledgePackCheck[] {
  return [check('instances', issues.length === 0, issues.length === 0 ? `${instances.length} instances resolved` : issues.join('; '))]
}

function clockChecks(clock: ClockViewData, issues: readonly string[]): KnowledgePackCheck[] {
  return [
    check('clock.paths', issues.length === 0, issues.length === 0 ? `${clock.paths.length} consumer paths resolved` : issues.join('; ')),
    check('clock.nodes', clock.nodes.length > 0, `${clock.nodes.length} nodes`),
  ]
}

function requireTargetPart(manifest: ProjectSkillManifest, part: string): void {
  const target = manifest.target
  const targetParts = asArray(target['parts']) ?? [target['part']]
  if (!targetParts.includes(part)) {
    throw new KnowledgeViewError('view_part_mismatch', `part ${part} is not in package target parts`)
  }
}

/**
 * 读取一个知识包并生成三视图 DTO + 体检结果。
 * 这是纯读取路径：不执行 query.cjs，不启动子进程，不写任何文件。
 */
export function readKnowledgeViewsFromSource(source: KnowledgeViewSource, options: KnowledgeViewOptions): KnowledgeViews {
  requireTargetPart(source.manifest, options.part)
  const pinResult = readPins(source, options)
  const peripheralResult = readPeripheral(source, options)
  const clockResult = readClock(source, options, peripheralResult.data.instances.map(instance => instance.name))
  const checks: KnowledgePackCheck[] = [
    check('manifest', true, 'manifest and declared files verified'),
    check('target', true, `${options.part} is a declared target`),
    ...pinChecks(pinResult.data, options.packageName, pinResult.data.pins, pinResult.gpioPins),
    ...peripheralChecks(peripheralResult.data.instances, peripheralResult.issues),
    ...clockChecks(clockResult.data, clockResult.issues),
  ]
  if (pinResult.issues.length > 0) checks.push(warn('pins.issues', pinResult.issues.join('; ')))
  const status = checks.some(item => item.status === 'fail')
    ? 'error'
    : checks.some(item => item.status === 'warn') ? 'warning' : 'ok'
  const gaps = checks.filter(item => item.status !== 'pass').map(item => `${item.id}: ${item.detail}`)
  const health: KnowledgePackHealth = {
    status,
    checks,
    counts: {
      pins: pinResult.data.pins.length,
      gpioPins: pinResult.gpioPins,
      instances: peripheralResult.data.instances.length,
      clockConsumers: clockResult.consumerCount,
    },
    gaps,
  }
  return {
    pin: pinResult.data,
    peripheral: peripheralResult.data,
    clock: clockResult.data,
    health,
  }
}

/** 已安装用户库路径：每次读取都先复用 KnowledgeSkillStore.verify，再读实际字节。 */
export function readInstalledKnowledgeViews(
  store: KnowledgeSkillStore,
  entry: KnowledgeSkillEntry,
  options: KnowledgeViewOptions,
): KnowledgeViews {
  const available = store.requireAvailable(entry)
  const manifest = store.verify(available)
  const result = readKnowledgeViewsFromSource({ directory: store.directory(available), manifest }, options)
  store.requireAvailable(available)
  return result
}

/** 校验锁定身份、已安装 manifest 和实际引脚文件，仅消费封装脚数据。 */
export function readInstalledKnowledgePins(
  store: KnowledgeSkillStore,
  pin: KnowledgeReferencePin,
  options: Pick<KnowledgeViewOptions, 'part' | 'packageName'>,
): PinViewData {
  const entry = store.requireAvailable(pin)
  const manifest = store.manifest(entry)
  requireTargetPart(manifest, options.part)
  const { data } = readPins({ directory: store.directory(entry), manifest }, options)
  if (data.pins.length === 0) {
    throw new KnowledgeViewError('view_pins_missing', `pins.json has no usable pins for ${options.part}`)
  }
  store.requireAvailable(pin)
  return data
}

/** Read the generator's device name for an exact part and package from a locked series profile. */
export function readInstalledProjectDevice(
  store: KnowledgeSkillStore,
  pin: KnowledgeReferencePin,
  { part, packageName }: Pick<KnowledgeViewOptions, 'part' | 'packageName'>,
): string | undefined {
  const entry = store.requireAvailable(pin)
  const manifest = store.manifest(entry)
  const series = asString(manifest.target['series'])
  if (manifest.target['kind'] !== 'mcu-series' || series === undefined || !/^[A-Za-z0-9_-]+$/u.test(series)) return undefined
  requireTargetPart(manifest, part)
  const path = `references/knowledge/project/profiles/${series}.json`
  const profile = asRecord(JSON.parse(readVerifiedSkillText(store.directory(entry), manifest, path).text))
  if (profile?.['profileFormat'] !== 'mcu-project-profile/1' || profile['series'] !== series) return undefined
  const partProfile = asRecord(asRecord(profile['parts'])?.[part])
  if (partProfile?.['package'] !== packageName) return undefined
  store.requireAvailable(pin)
  return asString(partProfile['device'])
}
