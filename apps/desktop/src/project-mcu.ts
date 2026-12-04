/**
 * 工程 MCU 识别：只读取工程内可核对的构建输入，不执行工具、不改文件。
 * 识别顺序与来源独立保留：Keil `.uvprojx` 的 `<Device>`、IAR `.ewp` 的器件选项、
 * `.em_skill.json` 构建回执里的 `target_mcu`。同一工程出现多个不同料号时返回冲突，
 * 由调用方让用户确认，而不是按优先级猜一个。
 */
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { XMLParser } from 'fast-xml-parser'
import type { DetectedMcuPart, McuPartDetection, ProjectBuildEntry, ProjectBuildTarget, ProjectMetadata } from './project-details.js'

export type { DetectedMcuPart, McuPartDetection, McuPartSource } from './project-details.js'

const PART_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u
const MAX_SCAN_DEPTH = 3
const MAX_FILE_BYTES = 8 * 1024 * 1024
const SKIP_DIRECTORIES = new Set([
  '.git', '.agents', '.mcu-desktop', '.vs', 'node_modules', 'output', 'build', 'dist', 'rte', 'debugconfig',
  'drivers', 'middlewares',
])

function normalizePart(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  let value = raw.trim().replace(/^['"]|['"]$/gu, '')
  if (value === '') return undefined
  // `.em_skill.json` 的 `target_mcu` 常带厂商说明（制表符或空格分隔）；取第一个词。
  value = value.split(/[\t\r\n]+/u)[0]!.trim().split(/\s+/u)[0]!
  // IAR 偶见 `Vendor/Part` 形式；保留料号段。
  value = value.split('/').pop()!.trim()
  return PART_PATTERN.test(value) ? value : undefined
}

function readSmallFile(path: string): string | undefined {
  try {
    const stats = lstatSync(path)
    if (!stats.isFile() || stats.size > MAX_FILE_BYTES) return undefined
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

function collectProjectFiles(root: string): { build: ProjectBuildEntry[]; legacy: string[] } {
  const build: ProjectBuildEntry[] = []
  const legacy: string[] = []
  const walk = (directory: string, depth: number): void => {
    if (depth > MAX_SCAN_DEPTH) return
    let entries
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const path = join(directory, entry.name)
      const name = entry.name.toLowerCase()
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(name)) walk(path, depth + 1)
      } else if (entry.isFile()) {
        const file = relative(root, path).split('\\').join('/')
        if (name.endsWith('.mcustudio')) legacy.push(path)
        else if (name.endsWith('.uvprojx')) build.push({ toolchain: 'MDK-ARM', path: file })
        else if (name.endsWith('.ewp')) build.push({ toolchain: 'IAR', path: file })
        else if (name === 'eide.yml' && file.endsWith('.eide/eide.yml')) build.push({ toolchain: 'EIDE', path: file })
        else if (name === 'makefile') build.push({ toolchain: 'Makefile', path: file })
        else if (name === 'cmakelists.txt') build.push({ toolchain: 'CMake', path: file })
      }
    }
  }
  walk(root, 0)
  return { build, legacy }
}

function collectStringValues(value: unknown, key: string, found: string[]): void {
  if (Array.isArray(value)) {
    for (const row of value) collectStringValues(row, key, found)
    return
  }
  if (value === null || typeof value !== 'object') return
  for (const [name, child] of Object.entries(value)) {
    if (name === key && typeof child === 'string') found.push(child)
    else collectStringValues(child, key, found)
  }
}

function detectFromBuildEntry(root: string, entry: ProjectBuildEntry): DetectedMcuPart[] {
  const keil = entry.toolchain === 'MDK-ARM'
  if (!keil && entry.toolchain !== 'IAR') return []
  const text = readSmallFile(join(root, entry.path))
  if (text === undefined) return []
  const pattern = keil ? /<Device>\s*([^<]+?)\s*<\/Device>/gu
    : /<name>(?:OGChipSelectEdit|Device|Chip)<\/name>\s*<state>([^<]+)<\/state>/gu
  return [...text.matchAll(pattern)].flatMap(match => {
    const part = normalizePart(match[1])
    return part === undefined ? [] : [{ part, source: keil ? 'keil-device' : 'iar-device', evidence: entry.path }]
  })
}

/** Named selections are scoped to the build entry in which they occur. */
export function inspectProjectBuildTargets(root: string): ProjectBuildTarget[] {
  return collectProjectFiles(root).build.flatMap<ProjectBuildTarget>(entry => {
    const keil = entry.toolchain === 'MDK-ARM'
    if (!keil && entry.toolchain !== 'IAR') return [{ ...entry, selector: null }]
    const source = readSmallFile(join(root, entry.path))
    if (source === undefined || /<!DOCTYPE/iu.test(source)) return []
    let parsed: BuildTargetXml
    try { parsed = buildTargetParser.parse(source, true) as BuildTargetXml }
    catch { return [] }
    const selections = keil
      ? xmlList(parsed.Project?.Targets?.Target).map(value => ({
        name: value.TargetName, devices: [value.TargetOption?.TargetCommonOption?.Device],
      }))
      : xmlList(parsed.project?.configuration).map(value => ({
        name: value.name,
        devices: xmlList(value.settings).flatMap(settings => xmlList(settings.data?.option))
          .filter(option => typeof option.name === 'string' && IAR_DEVICE_OPTIONS.has(option.name)).map(option => option.state),
      }))
    const targets = selections.flatMap(({ name, devices }) => {
      if (typeof name !== 'string' || name === '') return []
      const parts = new Set(devices.flatMap(device => {
        const part = typeof device === 'string' ? normalizePart(device.replaceAll('\\t', '\t')) : undefined
        return part === undefined ? [] : [part]
      }))
      const part = parts.size === 1 ? [...parts][0] : undefined
      return [{ ...entry, selector: name, ...(part === undefined ? {} : { part }) }]
    })
    return targets.filter(target => targets.filter(item => item.selector === target.selector).length === 1)
  })
}

type XmlList<T> = T | T[]
function xmlList<T>(value: XmlList<T> | undefined): T[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value]
}
interface BuildTargetXml {
  Project?: { Targets?: { Target?: XmlList<{
    TargetName?: unknown
    TargetOption?: { TargetCommonOption?: { Device?: unknown } }
  }> } }
  project?: { configuration?: XmlList<{
    name?: unknown
    settings?: XmlList<{ data?: { option?: XmlList<{ name?: unknown; state?: unknown }> } }>
  }> }
}
const buildTargetParser = new XMLParser({ parseTagValue: false, maxNestedTags: 96 })
const IAR_DEVICE_OPTIONS = new Set(['OGChipSelectEdit', 'OGChipSelectEditMenu', 'Device', 'Chip'])

function readLegacyConfig(file: string): Record<string, unknown> | undefined {
  const text = readSmallFile(file)
  if (text === undefined) return undefined
  try {
    const data = JSON.parse(text.replace(/^\uFEFF/u, '')) as unknown
    return typeof data === 'object' && data !== null && !Array.isArray(data) ? data as Record<string, unknown> : undefined
  } catch {
    return undefined
  }
}

function detectFromEmbeddedSkill(root: string): DetectedMcuPart[] {
  const file = join(root, '.em_skill.json')
  if (!existsSync(file)) return []
  const text = readSmallFile(file)
  if (text === undefined) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return []
  }
  const values: string[] = []
  collectStringValues(parsed, 'target_mcu', values)
  return values.flatMap(raw => {
    const part = normalizePart(raw)
    return part === undefined ? [] : [{ part, source: 'embedded-skill' as const, evidence: '.em_skill.json' }]
  })
}

function dedupe(candidates: readonly DetectedMcuPart[]): DetectedMcuPart[] {
  const seen = new Set<string>()
  const result: DetectedMcuPart[] = []
  for (const candidate of candidates) {
    const key = candidate.part.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(candidate)
  }
  return result
}

export function detectProjectMcuPart(root: string): McuPartDetection {
  return inspectProjectFiles(root).detection
}

export function inspectProjectFiles(root: string): {
  readonly detection: McuPartDetection
  readonly buildEntries: readonly ProjectBuildEntry[]
  readonly metadata: ProjectMetadata
} {
  const { build, legacy } = collectProjectFiles(root)
  const configs = legacy.map(file => ({ file, data: readLegacyConfig(file) }))
  const candidates = dedupe([
    ...build.filter(entry => entry.toolchain === 'MDK-ARM').flatMap(entry => detectFromBuildEntry(root, entry)),
    ...detectFromEmbeddedSkill(root),
    ...build.filter(entry => entry.toolchain === 'IAR').flatMap(entry => detectFromBuildEntry(root, entry)),
    ...configs.flatMap(({ file, data }): DetectedMcuPart[] => {
      const part = typeof data?.['chip'] === 'string' ? normalizePart(data['chip']) : undefined
      return part === undefined ? [] : [{ part, source: 'legacy-config', evidence: relative(root, file) }]
    }),
  ])
  const config = configs.length === 1 ? configs[0]?.data : undefined
  const label = (value: unknown) => typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, 256) : undefined
  const displayName = label(config?.['name'])
  const sdkVersion = label(config?.['firmversion'])
  const framework = label(config?.['frameWork'])
  const toolchain = label(config?.['platform'])
  const mode = config?.['library_copy']
  const metadata: ProjectMetadata = {
    ...(displayName === undefined ? {} : { displayName }),
    ...(sdkVersion === undefined ? {} : { sdkVersion }),
    ...(framework === 'HAL' || framework === 'LL' || framework === 'STD' ? { library: framework } : {}),
    ...(toolchain === undefined ? {} : { toolchain }),
    ...(mode === 'all' || mode === 'need' ? { driverCopy: mode } : {}),
  }
  const found = { buildEntries: build, metadata }
  if (candidates.length === 0) {
    return { ...found, detection: { status: 'missing', problem: '未从工程文件识别到完整料号，可在关联知识包时选择。', candidates } }
  }
  if (candidates.length > 1) {
    const parts = candidates.map(candidate => candidate.part).join('、')
    return { ...found, detection: { status: 'conflict', problem: `工程文件中的芯片料号不一致：${parts}。请在关联知识包时确认。`, candidates } }
  }
  return { ...found, detection: { status: 'detected', detected: candidates[0]!, candidates } }
}
