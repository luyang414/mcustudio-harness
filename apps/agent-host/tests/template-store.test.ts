import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { projectSkillDigest } from '../src/knowledge/index.ts'
import { TemplateStore, inspectTemplate, readTemplateSkillText, toGeneratorManifest } from '../src/knowledge/template-store.ts'

const roots: string[] = []
function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'template-store-'))
  roots.push(root)
  return root
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex')
}

function writeFile(root: string, path: string, content: string): void {
  const target = join(root, ...path.split('/'))
  mkdirSync(join(target, '..'), { recursive: true })
  writeFileSync(target, content, 'utf8')
}

function buildTemplate(version = '0.1.0', body = '# Demo\n'): string {
  const root = temp()
  const skill = ['---', 'name: demo-project-create', 'description: Demo project creation skill.', '---', '', body].join('\n')
  const generator = 'process.stdout.write(JSON.stringify({ status: "ok" }))\n'
  const readme = '# Demo guide\n'
  const profile = JSON.stringify({ parts: { 'DEMO-1': { package: 'LQFP64' } }, sdk: { version: '1.0.0', system: 'Drivers/CMSIS/Device/Demo/system_demo.c' } })
  writeFile(root, 'SKILL.md', skill)
  writeFile(root, 'project-generate.mjs', generator)
  writeFile(root, 'references/project/README.md', readme)
  writeFile(root, 'references/knowledge/project/profiles/DEMO.json', profile)
  const files = [
    { path: 'SKILL.md', sha256: sha256(skill), bytes: Buffer.byteLength(skill) },
    { path: 'project-generate.mjs', sha256: sha256(generator), bytes: Buffer.byteLength(generator) },
    { path: 'references/project/README.md', sha256: sha256(readme), bytes: Buffer.byteLength(readme) },
    { path: 'references/knowledge/project/profiles/DEMO.json', sha256: sha256(profile), bytes: Buffer.byteLength(profile) },
  ]
  const manifest: Record<string, unknown> = {
    format: 'template-manifest/1',
    templateId: 'demo',
    version,
    vendor: 'demo',
    title: 'Demo template',
    templateKind: 'starter',
    supports: [{
      series: 'DEMO', part: 'DEMO-1', packageName: 'LQFP64', library: 'HAL', toolchain: 'MDK-ARM',
      sdkVersion: '1.0.0', devicePack: 'Demo.DFP.1.0.0',
    }],
    skill: { entry: 'SKILL.md', references: ['references/project/README.md'] },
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
    license: 'Demo license',
    distribution: 'distributable',
  }
  manifest.contentFingerprint = projectSkillDigest(manifest)
  writeFile(root, 'template.json', JSON.stringify(manifest, null, 2))
  return root
}

describe('用户级工程模板库', () => {
  it('安装、解析、读取声明的 Skill 引用并复用同版本', () => {
    const source = buildTemplate()
    const root = temp()
    const store = new TemplateStore({ root })
    const installed = store.install(source)
    expect(installed).toMatchObject({
      templateId: 'demo',
      version: '0.1.0',
      skillName: 'demo-project-create',
      reused: false,
    })
    expect(installed.directory).toBe(join(root, 'demo', '0.1.0'))
    expect(store.list()).toHaveLength(1)
    expect(store.resolve('demo', '0.1.0', installed.contentFingerprint).skillName).toBe('demo-project-create')
    expect(toGeneratorManifest(installed.manifest)).toMatchObject({
      content_fingerprint: installed.contentFingerprint,
      generator: { protocol: 'project-generate/1', profiles: ['DEMO'] },
    })
    expect(readTemplateSkillText(installed.directory, installed.manifest, 'SKILL.md').text).toContain('Demo project creation')
    expect(readTemplateSkillText(installed.directory, installed.manifest, 'references/project/README.md').text).toBe('# Demo guide\n')
    expect(() => readTemplateSkillText(installed.directory, installed.manifest, 'project-generate.mjs')).toThrow(/not declared/u)
    expect(store.install(source)).toMatchObject({ reused: true, contentFingerprint: installed.contentFingerprint })
  })

  it('拒绝同版本不同内容、篡改和清单外文件', () => {
    const source = buildTemplate()
    const root = temp()
    const store = new TemplateStore({ root })
    const installed = store.install(source)
    const changed = buildTemplate('0.1.0', '# Changed\n')
    expect(() => store.install(changed)).toThrow(/already exists with different content/u)
    writeFileSync(join(installed.directory, 'references/project/README.md'), '# Tampered\n')
    expect(() => inspectTemplate(installed.directory)).toThrow(/size mismatch|digest mismatch/u)
    expect(() => store.resolve('demo', '0.1.0', installed.contentFingerprint)).toThrow(/size mismatch|digest mismatch/u)
    const clean = store.install(buildTemplate('0.2.0'))
    writeFileSync(join(clean.directory, 'undeclared.txt'), 'x')
    expect(() => inspectTemplate(clean.directory)).toThrow(/undeclared file/u)
    store.remove('demo', '0.2.0')
    store.remove('demo', '0.1.0')
    expect(store.list()).toHaveLength(0)
    expect(existsSync(installed.directory)).toBe(false)
  })

  it('通过重定向的模板库安装、重载并读取 Skill 正文和引用', () => {
    const physicalRoot = temp()
    const root = join(temp(), 'library')
    symlinkSync(physicalRoot, root, 'junction')
    const store = new TemplateStore({ root })
    const installed = store.install(buildTemplate())
    const reloaded = store.resolve(installed.templateId, installed.version, installed.contentFingerprint)

    expect(readTemplateSkillText(installed.directory, installed.manifest, 'SKILL.md').text).toContain('Demo project creation')
    expect(readTemplateSkillText(reloaded.directory, reloaded.manifest, 'references/project/README.md').text).toBe('# Demo guide\n')
  })

  it('卸载拒绝越界路径和指向模板库外的目录链接', () => {
    const root = temp()
    const library = join(root, 'library')
    const external = join(root, '0.1.0')
    mkdirSync(library)
    writeFile(external, 'marker.txt', 'outside template library')
    symlinkSync(root, join(library, 'linked'), 'junction')
    const store = new TemplateStore({ root: library })

    expect(() => store.remove('..', '0.1.0')).toThrow()
    expect(() => store.remove('linked', '0.1.0')).toThrow()
    expect(existsSync(join(external, 'marker.txt'))).toBe(true)
  })

  it('拒绝通过引用的上级目录链接读取摘要相同的外部文件', () => {
    const installed = new TemplateStore({ root: temp() }).install(buildTemplate())
    const external = temp()
    writeFile(external, 'README.md', '# Demo guide\n')
    const parent = join(installed.directory, 'references', 'project')
    rmSync(join(parent, 'README.md'))
    rmdirSync(parent)
    symlinkSync(external, parent, 'junction')

    expect(() => readTemplateSkillText(installed.directory, installed.manifest, 'references/project/README.md')).toThrow(/escapes template/u)
  })

  it('拒绝模板库内部指向其他目录的模板 ID 链接', () => {
    const externalRoot = temp()
    const source = buildTemplate()
    const external = new TemplateStore({ root: externalRoot }).install(source)
    const root = temp()
    const store = new TemplateStore({ root })
    symlinkSync(join(externalRoot, external.templateId), join(root, external.templateId), 'junction')

    expect(store.list()).toEqual([])
    expect(() => store.resolve(external.templateId, external.version, external.contentFingerprint)).toThrow(/aliases another path/u)
    expect(() => store.install(buildTemplate('0.2.0'))).toThrow(/aliases another path/u)
    expect(existsSync(join(externalRoot, external.templateId, '0.2.0'))).toBe(false)
  })

  it('安装后可按模板 ID/版本重新获取，且指纹不匹配时拒绝', () => {
    const source = buildTemplate()
    const root = temp()
    const store = new TemplateStore({ root })
    const installed = store.install(source)
    store.remove('demo', '0.1.0')
    expect(store.get('demo', '0.1.0')).toBeUndefined()
    const reinstalled = store.install(source)
    expect(reinstalled.contentFingerprint).toBe(installed.contentFingerprint)
    expect(() => store.resolve('demo', '0.1.0', `sha256:${'0'.repeat(64)}`)).toThrow(/fingerprint mismatch/u)
  })
})
