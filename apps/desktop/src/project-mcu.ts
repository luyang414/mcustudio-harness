/**
 * 工程 MCU 识别：只读取工程内可核对的构建输入，不执行工具、不改文件。
 *
 * 识别顺序与来源独立保留：Keil `.uvprojx` 的 `<Device>`、IAR `.ewp` 的器件选项、
 * `.em_skill.json` 构建回执里的 `target_mcu`。同一工程出现多个不同料号时返回冲突，
 * 由调用方让用户确认，而不是按优先级猜一个。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

export type McuPartSource = 'project-config' | 'keil-device' | 'iar-device' | 'embedded-skill'

export interface DetectedMcuPart {
  readonly part: string
  readonly source: McuPartSource
  readonly evidence: string
}

export type McuPartDetection =
  | { readonly status: 'detected'; readonly detected: DetectedMcuPart; readonly candidates: readonly DetectedMcuPart[] }
  | { readonly status: 'missing'; readonly problem: string; readonly candidates: readonly DetectedMcuPart[] }
  | { readonly status: 'conflict'; readonly problem: string; readonly candidates: readonly DetectedMcuPart[] }

const PART_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u
const MAX_SCAN_DEPTH = 3
const MAX_FILE_BYTES = 8 * 1024 * 1024
const SKIP_DIRECTORIES = new Set([
  '.git', '.agents', '.mcu-desktop', '.vs', 'node_modules', 'Output', 'output', 'build', 'dist', 'RTE', 'DebugConfig',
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
    const stats = statSync(path)
    if (!stats.isFile() || stats.size > MAX_FILE_BYTES) return undefined
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

function collectFiles(root: string, extension: string): string[] {
  const found: string[] = []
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
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(entry.name)) walk(path, depth + 1)
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(extension)) {
        found.push(path)
      }
    }
  }
  walk(root, 0)
  return found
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

function detectFromKeil(root: string): DetectedMcuPart[] {
  const results: DetectedMcuPart[] = []
  for (const file of collectFiles(root, '.uvprojx')) {
    const text = readSmallFile(file)
    if (text === undefined) continue
    const match = /<Device>\s*([^<]+?)\s*<\/Device>/u.exec(text)
    const part = normalizePart(match?.[1])
    if (part !== undefined) results.push({ part, source: 'keil-device', evidence: relative(root, file) })
  }
  return results
}

function detectFromIar(root: string): DetectedMcuPart[] {
  const results: DetectedMcuPart[] = []
  for (const file of collectFiles(root, '.ewp')) {
    const text = readSmallFile(file)
    if (text === undefined) continue
    const match = /<name>(?:OGChipSelectEdit|Device|Chip)<\/name>\s*<state>([^<]+)<\/state>/u.exec(text)
    const part = normalizePart(match?.[1])
    if (part !== undefined) results.push({ part, source: 'iar-device', evidence: relative(root, file) })
  }
  return results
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
  const candidates = dedupe([
    ...detectFromKeil(root),
    ...detectFromEmbeddedSkill(root),
    ...detectFromIar(root),
  ])
  if (candidates.length === 0) {
    return { status: 'missing', problem: '未从工程文件识别到完整料号，请在「工程」登记。', candidates }
  }
  if (candidates.length > 1) {
    const parts = candidates.map(candidate => candidate.part).join('、')
    return { status: 'conflict', problem: `工程文件中的芯片料号不一致：${parts}。请确认后登记。`, candidates }
  }
  return { status: 'detected', detected: candidates[0]!, candidates }
}
