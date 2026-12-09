import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import {
  KnowledgeSkillStore,
  KnowledgeSkillStoreError,
  KNOWLEDGE_REGISTRY_FORMAT,
  projectSkillDigest,
} from '../src/knowledge/index.ts'

const roots: string[] = []
function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'knowledge-store-'))
  roots.push(root)
  return root
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function buildSource(version = '0.1.0', body = '# Demo\n'): string {
  const root = temp()
  mkdirSync(join(root, 'references'))
  const skill = ['---', 'name: kb-mcu-demo-demo', 'description: Demo MCU knowledge skill.', '---', '', body].join('\n')
  const notes = '# Notes\n'
  writeFileSync(join(root, 'SKILL.md'), skill, 'utf8')
  writeFileSync(join(root, 'references', 'notes.md'), notes, 'utf8')
  const generator = 'export const value = 1\n'
  writeFileSync(join(root, 'project-generate.mjs'), generator, 'utf8')
  const files = [
    { path: 'SKILL.md', sha256: sha256(skill), bytes: Buffer.byteLength(skill) },
    { path: 'references/notes.md', sha256: sha256(notes), bytes: Buffer.byteLength(notes) },
    { path: 'project-generate.mjs', sha256: sha256(generator), bytes: Buffer.byteLength(generator) },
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
    capabilities: ['usart'],
    license: 'Demo license',
    distribution: 'local_only',
    generator: {
      runtime: 'node',
      entry: 'project-generate.mjs',
      protocol: 'project-generate/1',
      engineVersion: '0.1.0',
      entrySha256: `sha256:${sha256(generator)}`,
      profiles: ['DEMO'],
      data: 'references/knowledge',
    },
    files,
  }
  manifest.content_fingerprint = projectSkillDigest(manifest)
  writeFileSync(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  return root
}

function errorCode(action: () => unknown): string | undefined {
  try {
    action()
  } catch (error) {
    return error instanceof KnowledgeSkillStoreError ? error.code : `unexpected:${String(error)}`
  }
  return undefined
}

it('checks inherited file digests against a peripheral package’s locked base manifest', () => {
  const source = buildSource()
  const path = 'references/notes.md'
  const manifestPath = join(source, 'manifest.json')
  const { content_fingerprint: _fingerprint, ...base } = JSON.parse(readFileSync(manifestPath, 'utf8'))
  base.capabilities = []
  base.version = '0.0.1'
  const fingerprint = projectSkillDigest(base)
  const coveragePath = 'references/knowledge/coverage.json'
  const basePath = 'references/knowledge/base-package-manifest.json'
  const writeCandidate = (notes: string) => {
    const files = new Map([
      [path, notes],
      [basePath, JSON.stringify({ ...base, content_fingerprint: fingerprint })],
      [coveragePath, JSON.stringify({ format: 'mcu-coverage-sample/1', gaps: [],
        basePackage: { packageId: base.package_id, version: base.version, contentFingerprint: fingerprint },
        items: [{ ipType: 'USART', status: 'covered', parts: ['DEMO-1'], scope: 'USART1', gaps: [] }],
      })],
    ])
    for (const [file, data] of files) writeFileSync(join(source, file), data)
    const payload = { ...base, version: '0.1.1', capabilities: ['usart'],
      files: [...base.files.filter((entry: { path: string }) => entry.path !== path),
        ...[...files].map(([file, data]) => ({ path: file, bytes: Buffer.byteLength(data), sha256: sha256(data) }))],
    }
    writeFileSync(manifestPath, JSON.stringify({ ...payload, content_fingerprint: projectSkillDigest(payload) }))
  }
  mkdirSync(join(source, 'references', 'knowledge'))
  const store = new KnowledgeSkillStore({ root: temp() })
  writeCandidate('# Notes\n')
  expect(store.inspect(source).manifest.version).toBe('0.1.1')
  writeCandidate('# Changed inherited notes\n')
  expect(() => store.install(source)).toThrow(/inherited file.*references\/notes.md/u)
})

describe('用户级知识库 Skill 存储', () => {
  it('安装、登记、解析并重复复用同一版本', () => {
    const source = buildSource()
    const root = temp()
    const store = new KnowledgeSkillStore({ root })
    const first = store.install(source)
    expect(first).toMatchObject({
      skillId: 'kb-mcu-demo-demo',
      version: '0.1.0',
      integrity: 'docs-only',
      reused: false,
    })
    expect(first.directory).toBe(join(root, 'skills', 'kb-mcu-demo-demo', '0.1.0'))
    expect(store.resolve('kb-mcu-demo-demo', '0.1.0', first.contentFingerprint)).toMatchObject({
      skillId: 'kb-mcu-demo-demo',
      version: '0.1.0',
    })
    expect(store.manifest(first).generator).toMatchObject({
      entry: 'project-generate.mjs',
      protocol: 'project-generate/1',
      engineVersion: '0.1.0',
      profiles: ['DEMO'],
      data: 'references/knowledge',
    })
    expect(store.list()).toHaveLength(1)

    const second = store.install(source)
    expect(second).toMatchObject({ reused: true, contentFingerprint: first.contentFingerprint })
    expect(store.list()).toHaveLength(1)
    const registry = JSON.parse(readFileSync(join(root, 'registry.json'), 'utf8')) as {
      format: string
      revision: number
      skills: unknown[]
      removing: unknown[]
    }
    expect(registry).toMatchObject({ format: KNOWLEDGE_REGISTRY_FORMAT, revision: 1, removing: [] })
    expect(registry.skills).toHaveLength(1)
  })

  it('拒绝同版本不同内容、篡改内容和未登记目录', () => {
    const source = buildSource()
    const root = temp()
    const store = new KnowledgeSkillStore({ root })
    const installed = store.install(source)
    const changed = buildSource('0.1.0', '# Changed\n')
    expect(errorCode(() => store.install(changed))).toBe('skill_fingerprint_mismatch')

    writeFileSync(join(installed.directory, 'SKILL.md'), 'tampered\n', 'utf8')
    expect(errorCode(() => store.verify(installed))).toBe('skill_tampered')
    expect(errorCode(() => store.resolve('kb-mcu-demo-demo', '0.1.0', installed.contentFingerprint))).toBe('skill_tampered')
  })

  it('被引用时拒绝卸载，卸载失败可从 removing 恢复', () => {
    const source = buildSource()
    const root = temp()
    const store = new KnowledgeSkillStore({ root })
    const installed = store.install(source)
    expect(errorCode(() => store.remove(installed.skillId, installed.version, { references: ['project-a'] })))
      .toBe('refused/referenced_skill')
    store.remove(installed.skillId, installed.version)
    expect(store.list()).toHaveLength(0)
    expect(existsSync(installed.directory)).toBe(false)
    expect(JSON.parse(readFileSync(join(root, 'registry.json'), 'utf8')).removing).toEqual([])
  })

  it('启动恢复清掉删除事务和暂存目录', () => {
    const source = buildSource()
    const root = temp()
    const store = new KnowledgeSkillStore({ root })
    const installed = store.install(source)
    const registry = JSON.parse(readFileSync(join(root, 'registry.json'), 'utf8')) as {
      format: string
      revision: number
      skills: unknown[]
      removing: unknown[]
    }
    writeFileSync(join(root, 'registry.json'), JSON.stringify({
      ...registry,
      skills: [],
      removing: [{
        skillId: installed.skillId,
        version: installed.version,
        contentFingerprint: installed.contentFingerprint,
        startedAt: new Date().toISOString(),
      }],
    }, null, 2), 'utf8')
    mkdirSync(join(root, '.staging', 'leftover'), { recursive: true })
    store.recover()
    expect(existsSync(installed.directory)).toBe(false)
    expect(existsSync(join(root, '.staging'))).toBe(false)
    expect(JSON.parse(readFileSync(join(root, 'registry.json'), 'utf8')).removing).toEqual([])
  })

  it('恢复不会回收仍被存活进程持有的暂存目录', () => {
    const root = temp()
    const staging = join(root, '.staging', 'live-install')
    mkdirSync(staging, { recursive: true })
    writeFileSync(join(staging, 'payload'), 'x', 'utf8')
    writeFileSync(join(root, '.registry.lock'), JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8')
    utimesSync(join(root, '.registry.lock'), new Date(0), new Date(0))
    const store = new KnowledgeSkillStore({ root, lock: { waitMs: 50 } })
    expect(errorCode(() => store.recover())).toBe('store_busy')
    expect(existsSync(staging)).toBe(true)
    rmSync(join(root, '.registry.lock'), { force: true })
    store.recover()
    expect(existsSync(staging)).toBe(false)
  })

  it('protects an active directory lock and can recover an abandoned empty lock', () => {
    const root = temp()
    const lock = join(root, '.registry.lock.d')
    const owner = join(lock, `${process.pid}-${randomUUID()}`)
    mkdirSync(lock)
    writeFileSync(owner, '')
    const store = new KnowledgeSkillStore({ root, lock: { waitMs: 50 } })
    expect(errorCode(() => store.recover())).toBe('store_busy')
    expect(existsSync(owner)).toBe(true)
    rmSync(owner)
    store.recover()
    expect(existsSync(lock)).toBe(false)
  })

  it('serializes two processes recovering the same abandoned lock', async () => {
    const root = temp()
    const lock = join(root, '.registry.lock.d')
    const dead = spawnSync(process.execPath, ['-e', ''])
    expect(dead.status).toBe(0)
    mkdirSync(lock)
    writeFileSync(join(lock, `${dead.pid}-${randomUUID()}`), '')
    writeFileSync(join(root, '.registry.lock'), JSON.stringify({ pid: dead.pid, at: Date.now() }))
    const moduleUrl = pathToFileURL(join(import.meta.dirname, '../src/knowledge/skill-store.ts')).href
    const childSource = `
      import { existsSync, mkdirSync, rmdirSync, writeFileSync } from 'node:fs'
      import { join } from 'node:path'
      import { KnowledgeSkillStore } from ${JSON.stringify(moduleUrl)}
      const [root, id, other] = process.argv.slice(1)
      const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
      writeFileSync(join(root, id), '')
      const deadline = Date.now() + 4000
      while (!existsSync(join(root, other)) && Date.now() < deadline) pause(5)
      if (!existsSync(join(root, other))) throw new Error('second process did not reach the barrier')
      const critical = join(root, 'critical')
      const store = new KnowledgeSkillStore({ root })
      store.updateProjectReference(join(root, id + '.json'), () => {
        mkdirSync(critical)
        return { previous: [], next: [], save() { pause(100); rmdirSync(critical) } }
      })
    `
    const contender = (id: string, other: string) => new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', childSource, root, id, other],
        { stdio: ['ignore', 'ignore', 'pipe'] })
      let stderr = ''
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
      child.on('error', reject)
      child.on('close', code => code === 0 ? resolve() : reject(new Error(stderr || `child quit with ${code}`)))
    })
    await Promise.all([contender('first', 'second'), contender('second', 'first')])
    expect(existsSync(lock)).toBe(false)
    expect(existsSync(join(root, '.registry.lock'))).toBe(false)
  }, 15_000)

  it('安装中断后可从 journal 恢复并重试同一包', () => {
    const source = buildSource()
    const root = temp()
    const store = new KnowledgeSkillStore({ root })
    const installed = store.install(source)
    const entry = { ...installed }
    delete (entry as { directory?: string }).directory
    delete (entry as { reused?: boolean }).reused
    const registry = JSON.parse(readFileSync(join(root, 'registry.json'), 'utf8')) as Record<string, unknown>
    writeFileSync(join(root, 'registry.json'), JSON.stringify({ ...registry, skills: [] }, null, 2), 'utf8')
    mkdirSync(join(root, '.transactions'), { recursive: true })
    writeFileSync(join(root, '.transactions', 'kb-mcu-demo-demo@0.1.0.json'), JSON.stringify({
      format: 'mcu-knowledge-install/0.1',
      entry,
      target: installed.directory,
    }, null, 2), 'utf8')

    const retried = store.install(source)
    expect(retried).toMatchObject({ reused: true, contentFingerprint: entry.contentFingerprint })
    const repaired = JSON.parse(readFileSync(join(root, 'registry.json'), 'utf8')) as { skills: unknown[] }
    expect(repaired.skills).toHaveLength(1)
    expect(existsSync(join(root, '.transactions', 'kb-mcu-demo-demo@0.1.0.json'))).toBe(false)
  })

  it('安装中断后恢复也失败时保留 journal，下一次恢复成功', () => {
    const source = buildSource()
    const root = temp()
    const store = new KnowledgeSkillStore({ root })
    const installed = store.install(source)
    const entry = { ...installed }
    delete (entry as { directory?: string }).directory
    delete (entry as { reused?: boolean }).reused
    const registry = JSON.parse(readFileSync(join(root, 'registry.json'), 'utf8')) as Record<string, unknown>
    writeFileSync(join(root, 'registry.json'), JSON.stringify({ ...registry, skills: [] }, null, 2), 'utf8')
    const journal = join(root, '.transactions', 'kb-mcu-demo-demo@0.1.0.json')
    mkdirSync(join(root, '.transactions'), { recursive: true })
    writeFileSync(journal, JSON.stringify({
      format: 'mcu-knowledge-install/0.1',
      entry,
      target: installed.directory,
    }, null, 2), 'utf8')

    const failing = new KnowledgeSkillStore({
      root,
      testHooks: { beforeRegistryWrite: () => { throw new Error('injected registry failure') } },
    })
    expect(() => failing.recover()).toThrow(/injected registry failure/u)
    expect(existsSync(journal)).toBe(true)

    const recovered = new KnowledgeSkillStore({ root })
    recovered.recover()
    expect(existsSync(journal)).toBe(false)
    expect(JSON.parse(readFileSync(join(root, 'registry.json'), 'utf8')).skills).toHaveLength(1)
    expect(recovered.install(source)).toMatchObject({ reused: true, contentFingerprint: entry.contentFingerprint })
  })

  it('工程和会话引用阻止卸载，解除引用后可卸载', () => {
    const source = buildSource()
    const root = temp()
    const store = new KnowledgeSkillStore({ root })
    const installed = store.install(source)
    const pin = {
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }
    const projectTarget = join(temp(), 'mcustudio.json')
    const sessionTarget = join(temp(), 'session.jsonl')
    store.upsertReference({ kind: 'project', target: projectTarget, status: 'confirmed', pins: [pin] })
    store.upsertReference({ kind: 'session', target: sessionTarget, status: 'pending', pins: [pin] })
    expect(store.referencesFor(installed.skillId, installed.version)).toHaveLength(2)
    expect(errorCode(() => store.remove(installed.skillId, installed.version))).toBe('refused/referenced_skill')
    expect(store.removeReference(projectTarget, 'project')).toBe(true)
    expect(errorCode(() => store.remove(installed.skillId, installed.version))).toBe('refused/referenced_skill')
    expect(store.removeReference(sessionTarget, 'session')).toBe(true)
    store.remove(installed.skillId, installed.version)
    expect(store.list()).toHaveLength(0)
    expect(store.references()).toHaveLength(0)
  })

  it('pending project reference protects old and new versions until commit', () => {
    const root = temp()
    const store = new KnowledgeSkillStore({ root })
    const old = store.install(buildSource('0.1.0'))
    const next = store.install(buildSource('0.2.0'))
    const target = join(temp(), 'mcustudio.json')
    const oldPin = { skillId: old.skillId, version: old.version, contentFingerprint: old.contentFingerprint }
    const nextPin = { skillId: next.skillId, version: next.version, contentFingerprint: next.contentFingerprint }
    store.upsertReference({ kind: 'project', target, status: 'pending', pins: [oldPin, nextPin] })
    expect(errorCode(() => store.remove(old.skillId, old.version))).toBe('refused/referenced_skill')
    expect(errorCode(() => store.remove(next.skillId, next.version))).toBe('refused/referenced_skill')
    store.upsertReference({ kind: 'project', target, status: 'confirmed', pins: [nextPin] })
    store.remove(old.skillId, old.version)
    expect(errorCode(() => store.remove(next.skillId, next.version))).toBe('refused/referenced_skill')
  })

  it('blocks removal while another store instance owns an active query lease', () => {
    const root = temp()
    const store = new KnowledgeSkillStore({ root })
    const installed = store.install(buildSource())
    const other = new KnowledgeSkillStore({ root })
    const release = store.acquireQueryReference(installed)
    expect(errorCode(() => other.remove(installed.skillId, installed.version))).toBe('refused/referenced_skill')
    release()
    other.remove(installed.skillId, installed.version)
    expect(other.get(installed.skillId, installed.version)).toBeUndefined()
  })

  it('releases a completed query while another writer holds the registry lock', () => {
    const root = temp()
    const store = new KnowledgeSkillStore({ root, lock: { waitMs: 20 } })
    const installed = store.install(buildSource())
    const release = store.acquireQueryReference(installed)
    const lock = join(root, '.registry.lock')
    writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }))
    try {
      release()
      expect(existsSync(lock)).toBe(true)
    } finally {
      rmSync(lock, { force: true })
    }
    store.remove(installed.skillId, installed.version)
  })

  it('recovers a dead query lease while retaining leases owned by this process', () => {
    const root = temp()
    const store = new KnowledgeSkillStore({ root })
    const installed = store.install(buildSource())
    const release = store.acquireQueryReference(installed)
    const child = spawnSync(process.execPath, ['-e', ''])
    expect(child.status).toBe(0)
    const dead = join(root, 'query-references', `${child.pid}-${randomUUID()}.json`)
    writeFileSync(dead, JSON.stringify(installed))
    store.recover()
    expect(existsSync(dead)).toBe(false)
    expect(errorCode(() => store.remove(installed.skillId, installed.version))).toBe('refused/referenced_skill')
    release()
    store.remove(installed.skillId, installed.version)
  })

  it('重新打开后保留 pending 会话引用', () => {
    const root = temp()
    const store = new KnowledgeSkillStore({ root })
    const target = join(temp(), 'session.jsonl')
    store.upsertReference({
      kind: 'session', target, status: 'pending',
      pins: [{ skillId: 'kb-mcu-demo-demo', version: '0.1.0', contentFingerprint: `sha256:${'a'.repeat(64)}` }],
    })
    const reopened = new KnowledgeSkillStore({ root })
    expect(reopened.references()).toMatchObject([{ kind: 'session', target, status: 'pending' }])
  })

  it('卸载引用检查在 registry 锁内执行', () => {
    const source = buildSource()
    const root = temp()
    const store = new KnowledgeSkillStore({ root, lock: { waitMs: 50 } })
    const installed = store.install(source)
    writeFileSync(join(root, '.registry.lock'), JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8')
    let called = false
    expect(errorCode(() => store.remove(installed.skillId, installed.version, {
      references: () => { called = true; return [] },
    }))).toBe('store_busy')
    expect(called).toBe(false)
    rmSync(join(root, '.registry.lock'), { force: true })
  })

  it('拒绝路径穿越和缺少发布字段的清单', () => {
    const source = buildSource()
    const manifestPath = join(source, 'manifest.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
    ;(manifest.files as { path: string }[])[0]!.path = '../SKILL.md'
    manifest.content_fingerprint = projectSkillDigest(Object.fromEntries(
      Object.entries(manifest).filter(([key]) => key !== 'content_fingerprint')))
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
    const store = new KnowledgeSkillStore({ root: temp() })
    expect(errorCode(() => store.install(source))).toBe('source_invalid')

    const missing = buildSource()
    const missingPath = join(missing, 'manifest.json')
    const value = JSON.parse(readFileSync(missingPath, 'utf8')) as Record<string, unknown>
    delete value.license
    delete value.distribution
    value.content_fingerprint = projectSkillDigest(Object.fromEntries(
      Object.entries(value).filter(([key]) => key !== 'content_fingerprint')))
    writeFileSync(missingPath, JSON.stringify(value, null, 2), 'utf8')
    expect(errorCode(() => new KnowledgeSkillStore({ root: temp() }).install(missing))).toBe('license_missing')
  })

  it('query 技能必须声明完整 query.binding', () => {
    const source = buildSource()
    const query = 'module.exports = { query: () => ({ status: "ok" }) }\n'
    writeFileSync(join(source, 'query.cjs'), query, 'utf8')
    const manifestPath = join(source, 'manifest.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
    ;(manifest.files as { path: string; sha256: string; bytes: number }[]).push({
      path: 'query.cjs',
      sha256: sha256(query),
      bytes: Buffer.byteLength(query),
    })
    manifest.query = {
      runtime: 'node',
      entry: 'query.cjs',
      protocol: 'vendor-query/1',
      binding: {
        format: 'vendor-query-binding/1',
        request: ['packageId', 'packageVersion', 'device', 'package'],
        response: ['packageId', 'packageVersion', 'device', 'package'],
      },
    }
    manifest.content_fingerprint = projectSkillDigest(Object.fromEntries(
      Object.entries(manifest).filter(([key]) => key !== 'content_fingerprint')))
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
    expect(new KnowledgeSkillStore({ root: temp() }).install(source)).toMatchObject({
      skillId: 'kb-mcu-demo-demo',
      querySha256: sha256(query),
    })

    const bad = buildSource()
    const badQuery = 'module.exports = {}\n'
    writeFileSync(join(bad, 'query.cjs'), badQuery, 'utf8')
    const badPath = join(bad, 'manifest.json')
    const badManifest = JSON.parse(readFileSync(badPath, 'utf8')) as Record<string, unknown>
    ;(badManifest.files as { path: string; sha256: string; bytes: number }[]).push({
      path: 'query.cjs',
      sha256: sha256(badQuery),
      bytes: Buffer.byteLength(badQuery),
    })
    badManifest.query = { runtime: 'node', entry: 'query.cjs', protocol: 'vendor-query/1' }
    badManifest.content_fingerprint = projectSkillDigest(Object.fromEntries(
      Object.entries(badManifest).filter(([key]) => key !== 'content_fingerprint')))
    writeFileSync(badPath, JSON.stringify(badManifest, null, 2), 'utf8')
    expect(errorCode(() => new KnowledgeSkillStore({ root: temp() }).install(bad))).toBe('query_binding_missing')
  })

  it('records the generator hash', () => {
    const source = buildSource()
    const root = temp()
    const store = new KnowledgeSkillStore({ root })
    const installed = store.install(source)
    expect(installed.generatorSha256).toMatch(/^[a-f0-9]{64}$/)
    expect(`sha256:${installed.generatorSha256}`).toBe(store.manifest(installed).generator?.entrySha256)
  })
})
