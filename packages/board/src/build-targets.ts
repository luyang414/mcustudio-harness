import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { XMLParser } from 'fast-xml-parser'

export interface ProjectBuildEntry {
  readonly toolchain: string
  readonly path: string
}

export interface ProjectBuildTarget extends ProjectBuildEntry {
  readonly selector: string | null
  readonly part?: string
}

export function sameBuildTarget(left: ProjectBuildTarget, right: ProjectBuildTarget | null): boolean {
  return left.path === right?.path && left.toolchain === right.toolchain && left.selector === right.selector
}

const PART_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u
const MAX_SCAN_DEPTH = 3
const MAX_FILE_BYTES = 8 * 1024 * 1024
const SKIP_DIRECTORIES = new Set([
  '.git', '.agents', '.mcustudio', '.mcu-desktop', '.vs', 'node_modules', 'output', 'build', 'dist', 'rte', 'debugconfig',
  'drivers', 'middlewares',
])

export function normalizePart(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined
  let value = raw.trim().replace(/^['"]|['"]$/gu, '')
  if (value === '') return undefined
  // `.em_skill.json` 的 `target_mcu` 常带厂商说明（制表符或空格分隔）；取第一个词。
  value = value.split(/[\t\r\n]+/u)[0]!.trim().split(/\s+/u)[0]!
  // IAR 偶见 `Vendor/Part` 形式；保留料号段。
  value = value.split('/').pop()!.trim()
  return PART_PATTERN.test(value) ? value : undefined
}

export function readSmallFile(path: string): string | undefined {
  try {
    const stats = lstatSync(path)
    if (!stats.isFile() || stats.size > MAX_FILE_BYTES) return undefined
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

export function collectProjectFiles(root: string): { build: ProjectBuildEntry[]; legacy: string[] } {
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

/** Named selections are scoped to the build entry in which they occur. */
export function inspectProjectBuildTargets(root: string): ProjectBuildTarget[] {
  return collectProjectFiles(root).build.flatMap<ProjectBuildTarget>(entry => {
    const keil = entry.toolchain === 'MDK-ARM'
    if (!keil && entry.toolchain !== 'IAR') return entry.toolchain === 'Makefile' ? [{ ...entry, selector: null }] : []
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
    const count = new Map<string, number>()
    for (const { name } of selections) {
      if (typeof name === 'string') count.set(name, (count.get(name) ?? 0) + 1)
    }
    return selections.flatMap(({ name, devices }) => {
      if (typeof name !== 'string' || name === '' || count.get(name) !== 1) return []
      const parts = new Set(devices.flatMap(device => {
        const part = typeof device === 'string' ? normalizePart(device.replaceAll('\\t', '\t')) : undefined
        return part === undefined ? [] : [part]
      }))
      if (parts.size > 1) return []
      const part = [...parts][0]
      return [{ ...entry, selector: name, ...(part === undefined ? {} : { part }) }]
    })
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
