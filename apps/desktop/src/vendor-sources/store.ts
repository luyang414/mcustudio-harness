import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { VendorSourceConfig } from './contract.js'

const SOURCE_ID = /^[a-z][a-z0-9-]{0,47}$/u

interface VendorSourceFile {
  readonly format: 'mcustudio-vendor-sources/1'
  readonly revision: number
  readonly sources: readonly VendorSourceConfig[]
}

function defaultFile(): VendorSourceFile {
  return { format: 'mcustudio-vendor-sources/1', revision: 0, sources: [] }
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label}无效`)
  return value as Record<string, unknown>
}

function parseConfig(value: unknown): VendorSourceConfig {
  const row = record(value, '厂商源配置')
  const id = row['id']
  const kind = row['kind']
  const location = row['location']
  const label = row['label']
  const enabled = row['enabled']
  if (typeof id !== 'string' || !SOURCE_ID.test(id) || (kind !== 'https' && kind !== 'directory')
    || typeof location !== 'string' || location.trim() === '' || typeof enabled !== 'boolean'
    || (label !== undefined && (typeof label !== 'string' || label.length > 80))) {
    throw new Error('厂商源配置字段无效')
  }
  return { id, kind, location, ...(typeof label === 'string' ? { label } : {}), enabled }
}

function parseFile(value: unknown): VendorSourceFile {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('厂商源配置格式无效')
  const row = value as Record<string, unknown>
  if (row['format'] !== 'mcustudio-vendor-sources/1' || !Number.isSafeInteger(row['revision'])
    || (row['revision'] as number) < 0 || !Array.isArray(row['sources'])) throw new Error('厂商源配置格式无效')
  const sources = (row['sources'] as unknown[]).map(parseConfig)
  if (new Set(sources.map(source => source.id)).size !== sources.length) throw new Error('厂商源配置存在重复 id')
  return { format: 'mcustudio-vendor-sources/1', revision: row['revision'] as number, sources }
}

export class VendorSourceStore {
  readonly file: string
  constructor(root: string) {
    this.file = join(root, 'vendor-sources.json')
  }

  read(): VendorSourceFile {
    if (!existsSync(this.file)) return defaultFile()
    return parseFile(JSON.parse(readFileSync(this.file, 'utf8')))
  }

  list(): readonly VendorSourceConfig[] {
    return this.read().sources
  }

  add(input: Omit<VendorSourceConfig, 'id' | 'enabled'> & { readonly enabled?: boolean }): VendorSourceConfig {
    const current = this.read()
    const config: VendorSourceConfig = {
      id: `src-${randomUUID()}`,
      kind: input.kind,
      location: input.location,
      ...(input.label === undefined ? {} : { label: input.label }),
      enabled: input.enabled ?? true,
    }
    parseConfig(config)
    if (current.sources.some(source => source.kind === config.kind && source.location === config.location)) {
      throw new Error('相同类型的厂商源已存在')
    }
    this.write([...current.sources, config], current.revision)
    return config
  }

  update(id: string, patch: { readonly label?: string; readonly enabled?: boolean }): VendorSourceConfig {
    const current = this.read()
    const index = current.sources.findIndex(source => source.id === id)
    if (index < 0) throw new Error('厂商源不存在')
    const source = current.sources[index]!
    const next: VendorSourceConfig = {
      ...source,
      ...(patch.label === undefined ? {} : { label: patch.label }),
      ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
    }
    parseConfig(next)
    const sources = [...current.sources]
    sources[index] = next
    this.write(sources, current.revision)
    return next
  }

  remove(id: string): void {
    const current = this.read()
    if (!current.sources.some(source => source.id === id)) throw new Error('厂商源不存在')
    this.write(current.sources.filter(source => source.id !== id), current.revision)
  }

  private write(sources: readonly VendorSourceConfig[], previousRevision: number): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`
    try {
      writeFileSync(temporary, `${JSON.stringify({ format: 'mcustudio-vendor-sources/1', revision: previousRevision + 1, sources }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
      renameSync(temporary, this.file)
    } catch (error) {
      rmSync(temporary, { force: true })
      throw error
    }
  }
}
