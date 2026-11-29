import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  buildKnowledgeQueryBundle,
  KnowledgeSkillStore,
  projectSkillDigest,
  runKnowledgeQuery,
} from '../src/knowledge/index.ts'

const roots: string[] = []
function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'knowledge-query-'))
  roots.push(root)
  return root
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function buildQuerySkill(query: string, version = '0.1.0'): string {
  const root = temp()
  mkdirSync(join(root, 'references', 'knowledge'), { recursive: true })
  const skill = ['---', 'name: kb-mcu-demo-demo', 'description: Demo MCU knowledge skill.', '---', '', '# Demo'].join('\n')
  const data = JSON.stringify({ id: 'demo.mcu', version }, null, 2)
  writeFileSync(join(root, 'SKILL.md'), skill, 'utf8')
  writeFileSync(join(root, 'references', 'knowledge', 'manifest.json'), data, 'utf8')
  writeFileSync(join(root, 'query.cjs'), query, 'utf8')
  const files = [
    { path: 'SKILL.md', sha256: sha256(skill), bytes: Buffer.byteLength(skill) },
    { path: 'references/knowledge/manifest.json', sha256: sha256(data), bytes: Buffer.byteLength(data) },
    { path: 'query.cjs', sha256: sha256(query), bytes: Buffer.byteLength(query) },
  ]
  const manifest: Record<string, unknown> = {
    format: 'mcustudio-knowledge-skill/0.1',
    skill_id: 'kb-mcu-demo-demo',
    package_id: 'demo.mcu',
    version,
    title: 'Demo MCU',
    domain: 'mcu',
    vendor: 'demo',
    subject: 'demo',
    target: { kind: 'mcu-series', vendor: 'demo', series: 'DEMO', parts: ['DEMO-1'] },
    entry: 'SKILL.md',
    query: {
      runtime: 'node',
      entry: 'query.cjs',
      protocol: 'vendor-query/1',
      binding: {
        format: 'vendor-query-binding/1',
        request: ['packageId', 'packageVersion', 'device', 'package'],
        response: ['packageId', 'packageVersion', 'device', 'package'],
      },
    },
    capabilities: ['usart'],
    license: 'Demo license',
    distribution: 'local_only',
    files,
  }
  manifest.content_fingerprint = projectSkillDigest(manifest)
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  return root
}

const QUERY = [
  "const fs = require('node:fs')",
  "const path = require('node:path')",
  'exports.query = (root, request) => {',
  "  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'))",
  '  return { status: "ok", packageId: manifest.id, packageVersion: manifest.version, device: request.device, data: { value: 7 } }',
  '}',
].join('\n')

describe('受验证知识查询执行器', () => {
  it('从内存包执行并返回回执', async () => {
    const store = new KnowledgeSkillStore({ root: temp() })
    const installed = store.install(buildQuerySkill(QUERY))
    const bundle = buildKnowledgeQueryBundle(store, installed)
    const result = await runKnowledgeQuery(bundle, { request: { device: 'DEMO-1' } })
    expect(result).toMatchObject({
      status: 'ok',
      receipt: { status: 'ok', packageId: 'demo.mcu', packageVersion: '0.1.0', device: 'DEMO-1' },
    })
  })

  it('校验后替换磁盘文件不影响已构造的内存包', async () => {
    const store = new KnowledgeSkillStore({ root: temp() })
    const installed = store.install(buildQuerySkill(QUERY))
    const bundle = buildKnowledgeQueryBundle(store, installed)
    writeFileSync(join(installed.directory, 'query.cjs'), 'throw new Error("tampered")\n', 'utf8')
    const result = await runKnowledgeQuery(bundle, { request: { device: 'DEMO-1' } })
    expect(result.status).toBe('ok')
    expect(() => buildKnowledgeQueryBundle(store, installed)).toThrow(/changed|tampered|digest|size/u)
  })

  it('子进程只允许 query 需要的只读模块', async () => {
    const store = new KnowledgeSkillStore({ root: temp() })
    const installed = store.install(buildQuerySkill('require("node:child_process"); exports.query = () => ({ status: "ok", data: null })\n'))
    const bundle = buildKnowledgeQueryBundle(store, installed)
    const result = await runKnowledgeQuery(bundle, { request: { device: 'DEMO-1' } })
    expect(result).toMatchObject({ status: 'error', code: 'query_failed' })
    if (result.status === 'error') expect(result.message).toMatch(/module not allowed/u)
  })

  it('取消时终止在途查询', async () => {
    const store = new KnowledgeSkillStore({ root: temp() })
    const installed = store.install(buildQuerySkill('exports.query = () => { setInterval(() => {}, 1000); return new Promise(() => {}) }\n'))
    const bundle = buildKnowledgeQueryBundle(store, installed)
    const controller = new AbortController()
    const pending = runKnowledgeQuery(bundle, { request: { device: 'DEMO-1' }, signal: controller.signal })
    setTimeout(() => controller.abort(), 100)
    await expect(pending).resolves.toMatchObject({ status: 'error', code: 'cancelled' })
  })
})
