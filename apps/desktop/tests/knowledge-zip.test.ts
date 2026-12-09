import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KnowledgeSkillStore, inspectTemplate, projectSkillDigest } from '@mcustudio/desktop-host/knowledge'
import { prepareKnowledgeSkillInstall } from '../src/knowledge-install.ts'
import { extractKnowledgeZip, extractTemplateZip } from '../src/knowledge-zip.ts'
import { prepareKnowledgeLibraryRemoval } from '../src/knowledge-library.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function zip(files: readonly { name: string; data: string; utf8?: boolean }[]): string {
  const local: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8')
    const data = Buffer.from(file.data, 'utf8')
    const flags = file.utf8 === false ? 0 : 0x0800
    const crc = crc32(data)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(flags, 6)
    header.writeUInt16LE(0, 8)
    header.writeUInt32LE(crc, 14)
    header.writeUInt32LE(data.length, 18)
    header.writeUInt32LE(data.length, 22)
    header.writeUInt16LE(name.length, 26)
    local.push(header, name, data)
    const row = Buffer.alloc(46)
    row.writeUInt32LE(0x02014b50, 0)
    row.writeUInt16LE(20, 4)
    row.writeUInt16LE(20, 6)
    row.writeUInt16LE(flags, 8)
    row.writeUInt16LE(0, 10)
    row.writeUInt32LE(crc, 16)
    row.writeUInt32LE(data.length, 20)
    row.writeUInt32LE(data.length, 24)
    row.writeUInt16LE(name.length, 28)
    row.writeUInt32LE(offset, 42)
    central.push(row, name)
    offset += header.length + name.length + data.length
  }
  const centralBytes = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralBytes.length, 12)
  end.writeUInt32LE(offset, 16)
  const root = mkdtempSync(join(tmpdir(), 'knowledge-zip-'))
  roots.push(root)
  const file = join(root, 'skill.zip')
  writeFileSync(file, Buffer.concat([...local, centralBytes, end]))
  return file
}

const skillId = 'kb-mcu-demo-demo'
const query = 'process.stdout.write("fixture")\n'
const manualPath = 'references/sources/originals/manual.txt'
const manual = 'Example vendor terms and data\n'
const coveragePath = 'references/knowledge/coverage.json'
const coverage = {
  format: 'mcu-coverage-sample/1',
  series: 'DEMO',
  items: [{ ipType: 'USART', status: 'partial', parts: ['DEMO-1'], scope: 'Polling RX', gaps: ['DMA unavailable'] }],
  gaps: ['Other IP types are outside this sample'],
}
const source = {
  source_id: 'demo-manual', kind: 'reference', version: '1', path: manualPath,
  sha256: `sha256:${sha256(manual)}`, license: 'Vendor terms', distribution: 'local_only',
}

function sha256(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex')
}

function bundle(overrides: Record<string, unknown> = {}, docsOnly = false, coverageData = coverage): { name: string; data: string }[] {
  const content = [
    { name: 'SKILL.md', data: `---\nname: ${skillId}\ndescription: Example MCU Skill\n---\n# Demo\n` },
    ...(docsOnly ? [] : [
      { name: 'query.cjs', data: query },
      { name: coveragePath, data: JSON.stringify(coverageData) },
      { name: manualPath, data: manual },
    ]),
  ]
  const payload = {
    format: 'mcustudio-knowledge-skill/0.1', skill_id: skillId, package_id: 'demo.mcu',
    version: '0.1.0', title: 'Demo MCU', domain: 'mcu', vendor: 'demo', subject: 'demo',
    target: { kind: 'mcu-series', vendor: 'demo', series: 'DEMO', parts: ['DEMO-1', 'DEMO-2'] },
    entry: 'SKILL.md', capabilities: ['usart'], license: 'Vendor terms', distribution: 'local_only',
    ...(docsOnly ? {} : {
      sources: [source],
      query: {
        entry: 'query.cjs', runtime: 'node', protocol: 'vendor-query/1',
        binding: { format: 'vendor-query-binding/1', request: ['packageId', 'packageVersion', 'device', 'package'], response: ['packageId', 'packageVersion', 'device', 'package'] },
      },
    }),
    files: content.map(({ name, data }) => ({ path: name, sha256: sha256(data), bytes: Buffer.byteLength(data) })),
    ...overrides,
  }
  const fields = Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined))
  return [...content, { name: 'manifest.json', data: JSON.stringify({ ...fields, content_fingerprint: projectSkillDigest(fields) }) }]
}

function writeBundle(directory: string, files: readonly { name: string; data: string }[]): void {
  for (const { name, data } of files) {
    const path = name.split('/')
    mkdirSync(join(directory, ...path.slice(0, -1)), { recursive: true })
    writeFileSync(join(directory, ...path), data)
  }
}

describe('知识库 ZIP 导入', () => {
  it('解压到唯一 skill 根目录', () => {
    const file = zip([
      { name: 'kb-mcu-demo-demo/manifest.json', data: '{"format":"x"}' },
      { name: 'kb-mcu-demo-demo/SKILL.md', data: '# Demo\n' },
    ])
    const destination = join(roots.at(-1)!, 'out')
    const extracted = extractKnowledgeZip(file, destination)
    expect(extracted).toEqual({ directory: join(destination, 'kb-mcu-demo-demo'), sha256: sha256(readFileSync(file)) })
    expect(readFileSync(join(extracted.directory, 'SKILL.md'), 'utf8')).toBe('# Demo\n')
  })

  it('模板 ZIP 以 template.json 为根标记', () => {
    const file = zip([
      { name: 'puya/template.json', data: '{"format":"template-manifest/1"}' },
      { name: 'puya/SKILL.md', data: '# Demo\n' },
    ])
    const destination = join(roots.at(-1)!, 'template-out')
    const extracted = extractTemplateZip(file, destination)
    expect(extracted).toEqual({ directory: join(destination, 'puya'), sha256: sha256(readFileSync(file)) })
  })

  it('检查合成工程模板归档的支持组合、Skill、生成入口和文件摘要', () => {
    const generator = { name: 'project-generate.mjs', data: 'export {}\n' }
    const files = [
      { name: 'SKILL.md', data: '---\nname: example-firmware\ndescription: Synthetic firmware template.\n---\n' },
      generator,
    ]
    const support = { series: 'EXAMPLE-M0', part: 'EXAMPLE-M0', packageName: 'QFN8', library: 'HAL', toolchain: 'MDK-ARM', sdkVersion: '1.0.0' }
    const manifest = {
      format: 'template-manifest/1', templateId: 'example', version: '0.1.0', vendor: 'example', templateKind: 'starter',
      supports: [support],
      skill: { entry: 'SKILL.md', references: [] },
      generator: { runtime: 'node', entry: generator.name, protocol: 'project-generate/1', engineVersion: '0.1.0',
        entrySha256: `sha256:${sha256(generator.data)}`, profiles: [support.series], dataSource: 'knowledge', data: 'references/knowledge' },
      files: files.map(({ name, data }) => ({ path: name, sha256: sha256(data), bytes: Buffer.byteLength(data) })),
    }
    const file = zip([...files, { name: 'template.json', data: JSON.stringify({ ...manifest, contentFingerprint: projectSkillDigest(manifest) }) }])
    const { directory } = extractTemplateZip(file, join(roots.at(-1)!, 'template-out'))
    expect(inspectTemplate(directory)).toMatchObject({
      skillName: 'example-firmware', manifest: { supports: [support], generator: manifest.generator },
      entry: { path: join(directory, generator.name), sha256: manifest.generator.entrySha256 },
    })
    writeFileSync(join(directory, generator.name), 'export [];\n')
    expect(() => inspectTemplate(directory)).toThrow(generator.name)
  })

  it('拒绝路径穿越和非 UTF-8 条目名', () => {
    const traversal = zip([{ name: '../evil.txt', data: 'x' }])
    expect(() => extractKnowledgeZip(traversal, join(roots.at(-1)!, 'a'))).toThrow(/不安全路径/u)
    const legacy = zip([{ name: 'kb/skill.txt', data: 'x', utf8: false }])
    expect(() => extractKnowledgeZip(legacy, join(roots.at(-1)!, 'b'))).toThrow(/UTF-8/u)
  })

  it.each(['kb/.. /escape.txt', 'kb/manifest.json.', 'kb/PRN.txt'])('拒绝有 Windows 保留路径语义的条目 %s', name => {
    const file = zip([{ name, data: 'x' }])
    expect(() => extractKnowledgeZip(file, join(roots.at(-1)!, 'unsafe'))).toThrow(/不安全路径/u)
  })

  it('确认前只读展示安装身份、目标和覆盖能力', () => {
    const files = bundle()
    const file = zip(files.map(({ name, data }) => ({ name: `${skillId}/${name}`, data })))
    const root = roots.at(-1)!
    const store = new KnowledgeSkillStore({ root: join(root, 'library') })
    const archive = extractKnowledgeZip(file, join(root, 'out'))
    const pending = prepareKnowledgeSkillInstall(store, archive.directory)

    expect(pending.preview).toMatchObject({
      title: 'Demo MCU',
      skillId: 'kb-mcu-demo-demo',
      version: '0.1.0',
      packageId: 'demo.mcu',
      target: 'mcu-series · DEMO',
      parts: ['DEMO-1', 'DEMO-2'],
      capabilities: ['usart'],
    })
    expect(existsSync(join(root, 'library', 'registry.json'))).toBe(false)
    const installed = pending.install()
    expect(installed.contentFingerprint).toContain('sha256:')
    expect(store.list()).toHaveLength(1)
  })

  it('从 ZIP 安装没有外设专项覆盖的 MCU 系列基础包', () => {
    const file = zip(bundle({ capabilities: [] }, false, { ...coverage, items: [], gaps: [] }))
    const root = roots.at(-1)!
    const store = new KnowledgeSkillStore({ root: join(root, 'library') })
    const { directory } = extractKnowledgeZip(file, join(root, 'out'))
    const pending = prepareKnowledgeSkillInstall(store, directory)
    expect(pending.preview.capabilities).toEqual([])
    expect(pending.install()).toMatchObject({ skillId, version: '0.1.0' })
    expect(store.list()).toHaveLength(1)
  })

  it.each([
    ['缺少覆盖清单', bundle({ capabilities: [] }, true), /coverage\.json/u],
    ['包含外设专项', bundle({ capabilities: [] }), /coverage\.json/u],
    ['单器件包', bundle({ capabilities: [], target: { kind: 'mcu-device', vendor: 'demo', part: 'DEMO-1' } }), /capabilities/u],
  ] as const)('拒绝空能力包的无效组合：%s', (_label, files, error) => {
    const file = zip(files)
    const root = roots.at(-1)!
    const store = new KnowledgeSkillStore({ root: join(root, 'library') })
    const { directory } = extractKnowledgeZip(file, join(root, 'out'))
    expect(() => prepareKnowledgeSkillInstall(store, directory)).toThrow(error)
    expect(store.list()).toEqual([])
  })

  it('拒绝确认窗口期间换成另一个完全有效的目录版本', () => {
    const root = mkdtempSync(join(tmpdir(), 'knowledge-approval-'))
    roots.push(root)
    const directory = join(root, 'package')
    writeBundle(directory, bundle({}, true))
    const store = new KnowledgeSkillStore({ root: join(root, 'library') })
    const pending = prepareKnowledgeSkillInstall(store, directory)
    writeBundle(directory, bundle({ title: 'Replacement MCU', version: '0.2.0' }, true))
    expect(() => pending.install()).toThrow(/changed since inspection/u)
    expect(store.list()).toEqual([])
  })

  it('暂存写入前再次替换清单时不会发布未经确认的内容', () => {
    const root = mkdtempSync(join(tmpdir(), 'knowledge-approval-'))
    roots.push(root)
    const directory = join(root, 'package')
    writeBundle(directory, bundle({}, true))
    let replaceAfterInspection = false
    class ReplacingStore extends KnowledgeSkillStore {
      override inspect(path: string) {
        const inspection = super.inspect(path)
        if (replaceAfterInspection) writeBundle(directory, bundle({ title: 'Replacement MCU' }, true))
        return inspection
      }
    }
    const library = join(root, 'library')
    const store = new ReplacingStore({ root: library })
    const pending = prepareKnowledgeSkillInstall(store, directory)
    replaceAfterInspection = true
    expect(() => pending.install()).toThrow(/changed since inspection/u)
    expect(existsSync(join(library, 'skills', skillId, '0.1.0'))).toBe(false)
    expect(store.list()).toEqual([])
  })

  it.each<[string, Record<string, unknown>, RegExp]>([
    ['非字符串料号', { target: { kind: 'mcu-series', vendor: 'demo', series: 'DEMO', parts: [42] } }, /target\.parts/u],
    ['重复料号', { target: { kind: 'mcu-series', vendor: 'demo', series: 'DEMO', parts: ['DEMO-1', 'DEMO-1'] } }, /target\.parts/u],
    ['非字符串外设', { capabilities: [1] }, /capabilities/u],
    ['缺少许可', { license: ' ' }, /license/u],
    ['值域外的分发方式', { distribution: 'public' }, /distribution/u],
    ['带本地来源却允许再分发', { distribution: 'distributable' }, /distribution/u],
    ['省略随包来源', { sources: undefined }, /sources/u],
    ['来源无版本', { sources: [{ ...source, version: '' }] }, /sources/u],
    ['非数组来源', { sources: {} }, /sources/u],
    ['重复来源 ID', { sources: [source, source] }, /sources/u],
    ['来源路径越界', { sources: [{ ...source, path: '../manual.txt' }] }, /sources/u],
    ['来源原件未收录', { sources: [{ ...source, path: 'references/sources/originals/missing.txt' }] }, /sources/u],
    ['来源摘要不符', { sources: [{ ...source, sha256: `sha256:${'f'.repeat(64)}` }] }, /sources/u],
    ['畸形 query', { query: [] }, /query/u],
    ['脚本未收录', { query: { runtime: 'node', entry: 'unknown.cjs', protocol: 'vendor-query/1' } }, /query/u],
  ])('检查清单时拒绝%s', (_title, overrides, message) => {
    const root = mkdtempSync(join(tmpdir(), 'knowledge-validation-'))
    roots.push(root)
    const directory = join(root, 'package')
    const store = new KnowledgeSkillStore({ root: join(root, 'library') })
    writeBundle(directory, bundle(overrides))
    expect(() => store.inspect(directory)).toThrow(message)
    expect(store.list()).toEqual([])
  })
})


it('allows confirmed uninstall of a referenced package and keeps the project bindings', () => {
  const root = mkdtempSync(join(tmpdir(), 'knowledge-removal-'))
  roots.push(root)
  const store = new KnowledgeSkillStore({ root: join(root, 'library') })
  const directory = join(root, 'package')
  writeBundle(directory, bundle({}, true))
  const { skillId, version, contentFingerprint } = store.install(directory)
  const pin = { skillId, version, contentFingerprint }
  const projectRoot = join(root, 'project')
  mkdirSync(projectRoot)
  const config = join(projectRoot, 'mcustudio.json')
  const configText = JSON.stringify({ schemaVersion: 1, knowledgeSkills: [pin] })
  writeFileSync(config, configText)
  store.upsertReference({ kind: 'project', target: config, status: 'confirmed', pins: [pin] })
  const offline = store.upsertReference({
    kind: 'project', target: join(root, 'offline', 'mcustudio.json'), status: 'confirmed', pins: [pin],
  })

  const preview = prepareKnowledgeLibraryRemoval(store, pin)
  expect(preview.projectRoots).toEqual([join(root, 'offline'), projectRoot])
  expect(store.get(skillId, version)).toBeDefined()
  expect(() => store.remove(skillId, version)).toThrow(/still referenced/u)

  const release = store.acquireQueryReference(pin)
  try { expect(() => preview.remove()).toThrow(/轮次/u) }
  finally { release() }

  const newProject = store.upsertReference({
    kind: 'project', target: join(root, 'another-project', 'mcustudio.json'), status: 'confirmed', pins: [pin],
  })
  expect(() => preview.remove()).toThrow(/引用已变化/u)
  expect(store.get(skillId, version)).toBeDefined()

  prepareKnowledgeLibraryRemoval(store, pin).remove()
  expect(store.get(skillId, version)).toBeUndefined()
  expect(readFileSync(config, 'utf8')).toBe(configText)
  expect(store.references()).toEqual(expect.arrayContaining([offline, newProject]))
  expect(store.install(directory).contentFingerprint).toBe(contentFingerprint)
})
