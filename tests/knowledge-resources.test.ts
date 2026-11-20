import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import {
  KnowledgeResourceError,
  LOCK_FORMAT,
  RESOURCE_FORMAT,
  RESOURCE_PATHS,
  fetchRuntimeArtifacts,
  parseManifest,
  pthFileName,
  readLock,
  runtimeFingerprint,
  sealResourceManifest,
  sha256File,
  verifyKnowledgeResources,
  type KnowledgeRuntimeLock,
  type RuntimeIdentity,
} from '../scripts/knowledge-resources.ts'
import { packagedKnowledgeEnvironment } from '../apps/desktop/src/knowledge-resources.js'

/**
 * 随包知识资源的清单、哈希与离线核验（任务 4）。
 *
 * 合成资源树 + 注入探测函数：不下载运行时也能覆盖诊断路径；真实运行时由
 * `pnpm knowledge:resources:verify` 和打包产物核验覆盖。
 */
const roots: string[] = []
const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..')

function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'kb-resources-'))
  roots.push(root)
  return root
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function write(root: string, relative: string, text: string): void {
  const path = join(root, ...relative.split('/'))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}

const identity: RuntimeIdentity = {
  python_version: '3.12.10',
  implementation: 'CPython',
  platform: 'win32',
  version: '3.12.10 (tags/v3.12.10) [MSC v.1943 64 bit (AMD64)]',
  jsonschema: '4.26.0',
  executable: 'runtime/python.exe',
  prefix: 'runtime',
  base_prefix: 'runtime',
  isolated: true,
  path: ['runtime/python312.zip', 'runtime', 'engine/knowledge/local_query'],
}

interface Fixture {
  readonly root: string
  readonly lock: KnowledgeRuntimeLock
}

/** 合成最小资源树并按其内容封清单（真实锁文件、假解释器与假探测）。 */
function fixture(): Fixture {
  // 与安装布局一致：`<resources>/knowledge/`，桌面侧按同一相对位置解析默认环境。
  const root = join(temp(), 'knowledge')
  mkdirSync(root, { recursive: true })
  const lock = readLock()
  write(root, RESOURCE_PATHS.python, 'fake interpreter')
  write(root, `${RESOURCE_PATHS.runtime}/${pthFileName(lock.runtime.python_version)}`, `${lock.runtime.path_entries.map(entry => entry.replaceAll('/', '\\')).join('\n')}\n`)
  write(root, RESOURCE_PATHS.entry, 'print("host invocation")\n')
  write(root, `${RESOURCE_PATHS.schema}/知识库本机查询.schema.json`, '{}\n')
  for (const name of lock.skills.names) write(root, `${RESOURCE_PATHS.skills}/${name}/SKILL.md`, `# ${name}\n`)
  write(root, RESOURCE_PATHS.notice, '# notice\n')
  sealResourceManifest({ target: root, lock, identity })
  return { root, lock }
}

function verify(root: string, options: { sampleRoot?: string } = {}) {
  return verifyKnowledgeResources({
    resourcesRoot: root,
    ...(options.sampleRoot === undefined ? {} : { sampleRoot: options.sampleRoot }),
    probes: {
      identity: () => identity,
      contract: () => ({ exitCode: 2, code: 'invalid_request', stderr: 'kb-local-query: invalid_request: test' }),
      sample: () => ({
        context: { exitCode: 0, contextRef: `ctx_${'a'.repeat(32)}` },
        facts: { exitCode: 0, status: 'known', bytes: 10, evidenceRefs: 1 },
        assess: { exitCode: 0, status: 'known', snapshotRef: 'snap:test' },
        executionProfile: { engine_version: '0.1.0' },
      }),
    },
  })
}

describe('随包资源清单与离线核验', () => {
  it('封清单后逐文件哈希、指纹与探测一致', () => {
    const { root, lock } = fixture()
    const manifestPath = join(root, RESOURCE_PATHS.manifest)
    const manifest = parseManifest(readFileSync(manifestPath, 'utf8'))
    expect(manifest.format).toBe(RESOURCE_FORMAT)
    expect(manifest.id).toBe(lock.distribution.id)
    expect(manifest.entry.path).toBe(RESOURCE_PATHS.entry)
    expect(manifest.files.length).toBeGreaterThan(5)
    expect(manifest.files.map(file => file.path)).toContain(RESOURCE_PATHS.python)
    expect(manifest.fingerprints.runtime).toBe(runtimeFingerprint(manifest.fingerprints.distribution, identity))

    const report = verify(root)
    expect(report.errors).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.manifestSha256).toMatch(/^[a-f0-9]{64}$/u)
    expect(report.contract?.code).toBe('invalid_request')
  })

  it('缺少资源目录或清单时给出明确诊断', () => {
    expect(verifyKnowledgeResources({ resourcesRoot: join(temp(), 'missing') }).errors[0]).toMatchObject({ code: 'resources_missing' })
    const empty = temp()
    expect(verifyKnowledgeResources({ resourcesRoot: empty }).errors[0]).toMatchObject({ code: 'manifest_missing' })
  })

  it('清单格式、重复条目与缺失文件失败关闭', () => {
    const { root } = fixture()
    const manifestPath = join(root, RESOURCE_PATHS.manifest)
    const original = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
    writeFileSync(manifestPath, JSON.stringify({ ...original, format: 'mcu-desktop-knowledge-resources/9' }), 'utf8')
    expect(verify(root).errors[0]).toMatchObject({ code: 'manifest_invalid' })

    const { root: missingFile } = fixture()
    rmSync(join(missingFile, ...RESOURCE_PATHS.entry.split('/')))
    expect(verify(missingFile).errors).toContainEqual(expect.objectContaining({ code: 'missing_file' }))
  })

  it('同尺寸改写按哈希失配报告，多出的文件按未登记报告', () => {
    const { root } = fixture()
    const manifest = parseManifest(readFileSync(join(root, RESOURCE_PATHS.manifest), 'utf8'))
    const recorded = manifest.files.find(file => file.path === RESOURCE_PATHS.entry)!
    const replacement = 'x'.repeat(recorded.bytes)
    writeFileSync(join(root, ...RESOURCE_PATHS.entry.split('/')), replacement, 'utf8')
    expect(verify(root).errors).toContainEqual(expect.objectContaining({ code: 'hash_mismatch' }))

    const { root: extra } = fixture()
    write(extra, 'runtime/__pycache__/kb_local_query.cpython-312.pyc', 'stray')
    expect(verify(extra).errors).toContainEqual(expect.objectContaining({ code: 'unregistered_file' }))
  })

  it('缺 Skill 或 Schema 时列出具体项，不通过', () => {
    const { root } = fixture()
    rmSync(join(root, ...RESOURCE_PATHS.skills.split('/'), 'mcu-clock-tree'), { recursive: true, force: true })
    expect(verify(root).errors).toContainEqual(expect.objectContaining({ code: 'skill_missing' }))

    const { root: schemaGone } = fixture()
    rmSync(join(schemaGone, ...RESOURCE_PATHS.schema.split('/'), '知识库本机查询.schema.json'))
    expect(verify(schemaGone).errors).toContainEqual(expect.objectContaining({ code: 'schema_missing' }))
  })

  it('清单指纹被改写或入口探测不符时失败关闭', () => {
    const { root } = fixture()
    const manifestPath = join(root, RESOURCE_PATHS.manifest)
    const document = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
    const fingerprints = document['fingerprints'] as Record<string, string>
    writeFileSync(manifestPath, JSON.stringify({ ...document, fingerprints: { ...fingerprints, distribution: `sha256:${'0'.repeat(64)}` } }), 'utf8')
    expect(verify(root).errors).toContainEqual(expect.objectContaining({ code: 'fingerprint_mismatch' }))

    const { root: entryBroken } = fixture()
    const report = verifyKnowledgeResources({
      resourcesRoot: entryBroken,
      probes: {
        identity: () => identity,
        contract: () => ({ exitCode: 0, code: '', stderr: '' }),
      },
    })
    expect(report.errors).toContainEqual(expect.objectContaining({ code: 'entry_probe_failed' }))
  })

  it('解释器版本不符或路径跑到资源包外时报告运行时问题', () => {
    const { root } = fixture()
    const drifted = verifyKnowledgeResources({
      resourcesRoot: root,
      probes: {
        identity: () => ({ ...identity, python_version: '3.12.99' }),
        contract: () => ({ exitCode: 2, code: 'invalid_request', stderr: '' }),
      },
    })
    expect(drifted.errors).toContainEqual(expect.objectContaining({ code: 'runtime_mismatch' }))
    expect(drifted.errors).toContainEqual(expect.objectContaining({ code: 'fingerprint_mismatch' }))

    const escaped = verifyKnowledgeResources({
      resourcesRoot: root,
      probes: {
        identity: () => { throw new KnowledgeResourceError('runtime_not_isolated', 'reads the user site-packages') },
        contract: () => ({ exitCode: 2, code: 'invalid_request', stderr: '' }),
      },
    })
    expect(escaped.errors[0]).toMatchObject({ code: 'runtime_not_isolated' })
  })

  it('桌面从同一份清单解析安装目录默认环境', () => {
    const { root } = fixture()
    const installed = packagedKnowledgeEnvironment(dirname(root), {})
    expect(installed.problem).toBeUndefined()
    expect(installed.env).toEqual({
      MCU_KNOWLEDGE_ENTRY: join(root, ...RESOURCE_PATHS.entry.split('/')),
      MCU_KNOWLEDGE_PYTHON: join(root, ...RESOURCE_PATHS.python.split('/')),
      MCU_KNOWLEDGE_SKILLS: join(root, ...RESOURCE_PATHS.skills.split('/')),
      MCU_KNOWLEDGE_MANIFEST: join(root, RESOURCE_PATHS.manifest),
    })
  })

  it('给出样本时追加本机 local_only 调用回执', () => {
    const { root } = fixture()
    const sample = temp()
    const report = verify(root, { sampleRoot: sample })
    expect(report.ok).toBe(true)
    expect(report.sample?.facts.status).toBe('known')
    expect(report.sample?.assess?.snapshotRef).toBe('snap:test')
  })
})

describe('固定运行时锁', () => {
  it('锁文件声明固定运行时、依赖与执行器基线', () => {
    const lock = readLock()
    expect(lock.format).toBe(LOCK_FORMAT)
    expect(lock.runtime.python_version).toBe('3.12.10')
    expect(lock.runtime.implementation).toBe('CPython')
    expect(lock.dependencies.map(dependency => dependency.name)).toEqual(
      expect.arrayContaining(['attrs', 'jsonschema', 'jsonschema-specifications', 'referencing', 'rpds-py', 'typing-extensions']),
    )
    expect(lock.engine.files.map(file => file.path)).toContain('knowledge/local_query/kb_local_query.py')
    expect(lock.skills.names).toEqual(['mcu-clock-tree', 'mcu-peripheral-config', 'mcu-project-workflow'])
    expect(pthFileName(lock.runtime.python_version)).toBe('python312._pth')
  })

  it('执行器默认来自仓库内固定副本，不依赖开发机设计仓路径', () => {
    const lock = readLock()
    expect(lock.engine.default_source).toBe('resources/knowledge-engine')
    for (const file of lock.engine.files) {
      const path = join(repoRoot, ...lock.engine.default_source.split('/'), ...file.path.split('/'))
      expect(sha256File(path)).toBe(file.sha256)
    }
  })

  it('未启用知识包时 Windows 构建配置不要求 knowledge 清单', () => {
    const stage = join(temp(), 'stage')
    mkdirSync(stage, { recursive: true })
    const config = pathToFileURL(join(repoRoot, 'apps', 'desktop', 'electron-builder.config.mjs')).href
    const probe = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(config)})`], {
      cwd: repoRoot,
      env: { ...process.env, MCU_DESKTOP_STAGE: stage, MCU_KNOWLEDGE_PACK: '' },
      encoding: 'utf8',
    })
    expect(probe.status, probe.stderr).toBe(0)

    const required = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(config)})`], {
      cwd: repoRoot,
      env: { ...process.env, MCU_DESKTOP_STAGE: stage, MCU_KNOWLEDGE_PACK: '1' },
      encoding: 'utf8',
    })
    expect(required.status).not.toBe(0)
    expect(required.stderr).toContain('staged knowledge resources are missing')
  })

  it('锁文件拒绝父目录段和不合规哈希', () => {
    const path = join(temp(), 'lock.json')
    const lock = JSON.parse(readFileSync(join(repoRoot, 'scripts', 'knowledge-runtime.lock.json'), 'utf8')) as Record<string, unknown>
    const engine = lock['engine'] as Record<string, unknown>
    const files = engine['files'] as Record<string, unknown>[]
    files[0] = { ...files[0], path: '../escape.py' }
    writeFileSync(path, JSON.stringify(lock), 'utf8')
    expect(() => readLock(path)).toThrow(/parent segments/u)

    const badHash = JSON.parse(JSON.stringify(lock)) as Record<string, unknown>
    ;(badHash['runtime'] as Record<string, unknown>)['sha256'] = 'not-a-hash'
    writeFileSync(path, JSON.stringify(badHash), 'utf8')
    expect(() => readLock(path)).toThrow(/lowercase hex/u)
  })

  it('下载内容哈希与锁不一致时拒绝写入缓存', async () => {
    const lock = readLock()
    const cache = temp()
    await expect(fetchRuntimeArtifacts({
      lock,
      cacheDir: cache,
      download: async () => new TextEncoder().encode('not the official artifact'),
    })).rejects.toThrow(/does not match the locked/u)
  })
})
