import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  readKnowledgeEvidence,
  readKnowledgeSource,
  searchKnowledgeSources,
  type KnowledgeSkillManifest,
} from '../src/knowledge/index.ts'
import { PROJECT_SKILL_FORMAT } from '../src/knowledge/project-skills.ts'

const roots: string[] = []
function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'knowledge-source-'))
  roots.push(root)
  return root
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function sha256Buffer(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

const manualSourceSha = `sha256:${'b'.repeat(64)}`
const sdkSourceSha = `sha256-tree:${'c'.repeat(64)}`
const chunks = [
  { chunk_id: 'c1', ordinal: 0, source_id: 'manual', source_sha256: manualSourceSha, section_slug: 'adc', title: 'ADC clock', text: 'The ADC clock is PCLK divided by adcDiv.' },
  { chunk_id: 'c2', ordinal: 1, source_id: 'manual', source_sha256: manualSourceSha, section_slug: 'gpio', title: 'GPIO', text: 'GPIO configuration uses MODER.' },
  { chunk_id: 'c3', ordinal: 2, source_id: 'manual', source_sha256: manualSourceSha, section_slug: 'adc', title: 'ADC sample', text: 'ADC sample time is configured in SMPR.' },
].map(row => JSON.stringify(row)).join('\n') + '\n'
const sdkPath = 'references/sources/sdk/PY32F072E_Firmware_V1.1.2/Drivers/adc.c'
const sdkText = 'void ADC_Init(void) {\n  /* ADC clock from PCLK */\n}\n'
const binaryPath = 'references/sources/sdk/PY32F072E_Firmware_V1.1.2/Drivers/binary.bin'
const binary = Buffer.from([0, 1, 2, 3])

function fixture(): { root: string; manifest: KnowledgeSkillManifest } {
  const root = temp()
  mkdirSync(join(root, 'references', 'sources', 'sdk', 'PY32F072E_Firmware_V1.1.2', 'Drivers'), { recursive: true })
  writeFileSync(join(root, 'references', 'sources', 'chunks.jsonl'), chunks, 'utf8')
  writeFileSync(join(root, ...sdkPath.split('/')), sdkText, 'utf8')
  writeFileSync(join(root, ...binaryPath.split('/')), binary)
  const manifest: KnowledgeSkillManifest = {
    format: PROJECT_SKILL_FORMAT,
    skill_id: 'kb-mcu-demo-demo',
    package_id: 'demo.mcu',
    version: '0.1.0',
    title: 'Demo MCU',
    domain: 'mcu',
    vendor: 'demo',
    subject: 'demo',
    target: { kind: 'mcu-series', vendor: 'demo', series: 'DEMO', parts: ['DEMO-1'] },
    entry: 'SKILL.md',
    capabilities: ['adc'],
    license: 'Demo license',
    distribution: 'local_only',
    sources: [
      { source_id: 'manual', kind: 'datasheet', fingerprint: manualSourceSha, original: 'originals/manual.pdf' },
      { source_id: 'sdk', kind: 'sdk', fingerprint: sdkSourceSha, original: 'sdk/PY32F072E_Firmware_V1.1.2' },
    ],
    files: [
      { path: 'references/sources/chunks.jsonl', sha256: sha256(chunks), bytes: Buffer.byteLength(chunks) },
      { path: sdkPath, sha256: sha256(sdkText), bytes: Buffer.byteLength(sdkText) },
      { path: binaryPath, sha256: sha256Buffer(binary), bytes: binary.length },
    ],
    content_fingerprint: `sha256:${'d'.repeat(64)}`,
  }
  return { root, manifest }
}

describe('知识库取证工具', () => {
  it('检索手册 chunks 并返回 chunk 定位', () => {
    const { root, manifest } = fixture()
    const result = searchKnowledgeSources({ directory: root, manifest, scope: 'manual', query: 'adc clock' })
    expect(result.total).toBe(1)
    expect(result.hits[0]).toMatchObject({
      scope: 'manual', sourceId: 'manual', sourceSha256: manualSourceSha, chunkId: 'c1', sectionSlug: 'adc',
    })
    expect(result.hits[0]!.snippet).toContain('PCLK')
    expect(result.hits[0]).not.toHaveProperty('page')
  })

  it('检索受管 SDK 文本并跳过二进制', () => {
    const { root, manifest } = fixture()
    const result = searchKnowledgeSources({ directory: root, manifest, scope: 'sdk', query: 'pclk' })
    expect(result.scanned.sdkFiles).toBe(1)
    expect(result.hits).toHaveLength(1)
    expect(result.hits[0]).toMatchObject({
      scope: 'sdk', sourceId: 'sdk', path: sdkPath, line: 2,
    })
  })

  it('all 同时返回手册和 SDK 命中', () => {
    const { root, manifest } = fixture()
    const result = searchKnowledgeSources({ directory: root, manifest, scope: 'all', query: 'adc' })
    expect(result.hits.map(hit => hit.scope)).toEqual(expect.arrayContaining(['manual', 'sdk']))
    expect(result.total).toBeGreaterThanOrEqual(3)
  })

  it('按 chunkId 分页读取手册正文', () => {
    const { root, manifest } = fixture()
    const first = readKnowledgeSource({ directory: root, manifest, scope: 'manual', chunkId: 'c1', limit: 10 })
    expect(first).toMatchObject({ scope: 'manual', chunkId: 'c1', sectionSlug: 'adc', offset: 0, truncated: true })
    expect(first.text).toBe('The ADC cl')
    if (first.scope !== 'manual' || first.nextOffset === undefined) throw new Error('expected next offset')
    const second = readKnowledgeSource({ directory: root, manifest, scope: 'manual', chunkId: 'c1', offset: first.nextOffset, limit: 100 })
    expect(second.text).toBe('ock is PCLK divided by adcDiv.')
    expect(second.truncated).toBe(false)
  })

  it('按 sectionSlug 和 ordinal 读取手册', () => {
    const { root, manifest } = fixture()
    expect(readKnowledgeSource({ directory: root, manifest, scope: 'manual', sectionSlug: 'adc', ordinal: 2 }).text)
      .toContain('SMPR')
    expect(readKnowledgeSource({ directory: root, manifest, scope: 'manual', sectionSlug: 'gpio' }).text)
      .toContain('MODER')
  })

  it('按行读取 SDK 文件', () => {
    const { root, manifest } = fixture()
    const result = readKnowledgeSource({ directory: root, manifest, scope: 'sdk', path: sdkPath, offset: 1, limit: 1 })
    expect(result).toMatchObject({ scope: 'sdk', sourceId: 'sdk', lineStart: 2, lineEnd: 2, truncated: true })
    expect(result.text).toBe('  /* ADC clock from PCLK */')
  })

  it('接受 evidence-map 的 sdk_path 与 1-based line', () => {
    const { root, manifest } = fixture()
    const result = readKnowledgeSource({
      directory: root, manifest, scope: 'sdk',
      path: 'PY32F072E_Firmware_V1.1.2/Drivers/adc.c', line: 2, limit: 1,
    })
    expect(result).toMatchObject({ scope: 'sdk', lineStart: 2, lineEnd: 2 })
    expect(result.text).toBe('  /* ADC clock from PCLK */')
  })

  it('打开查询返回的手册与 SDK 证据，并核对来源身份', () => {
    const { root, manifest } = fixture()
    const target = { directory: root, manifest }
    expect(readKnowledgeEvidence(target, { source_id: 'manual', chunk_id: 'c1' })).toMatchObject({
      scope: 'manual', sourceId: 'manual', chunkId: 'c1',
    })
    expect(readKnowledgeEvidence(target, { source_id: 'sdk', sdk_path: sdkPath, line: 2 })).toMatchObject({
      scope: 'sdk', sourceId: 'sdk', lineStart: 2, text: expect.stringContaining('PCLK'),
    })
    expect(() => readKnowledgeEvidence(target, { source_id: 'sdk', chunk_id: 'c1' })).toThrow(/source identity/u)
    expect(() => readKnowledgeEvidence(target, { source_id: 'sdk', sdk_path: sdkPath, line: 99 })).toThrow(/line/u)
  })

  it('源文件被替换后拒绝读取', () => {
    const { root, manifest } = fixture()
    writeFileSync(join(root, 'references', 'sources', 'chunks.jsonl'), chunks.replace('PCLK', 'HCLK'), 'utf8')
    expect(() => searchKnowledgeSources({ directory: root, manifest, scope: 'manual', query: 'adc' }))
      .toThrow(/changed after verification/u)
  })

  it('找不到 chunk 时明确失败', () => {
    const { root, manifest } = fixture()
    expect(() => readKnowledgeSource({ directory: root, manifest, scope: 'manual', chunkId: 'missing' }))
      .toThrow(/not found/u)
  })

  it('限制命中数量并标记截断', () => {
    const { root, manifest } = fixture()
    const result = searchKnowledgeSources({ directory: root, manifest, scope: 'manual', query: 'adc', limit: 1 })
    expect(result.hits).toHaveLength(1)
    expect(result.total).toBe(2)
    expect(result.truncated).toBe(true)
  })
})
