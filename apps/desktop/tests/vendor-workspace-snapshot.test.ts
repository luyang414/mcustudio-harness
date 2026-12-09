import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'
import { bundledVendorWorkspacePin, readVendorWorkspaceSnapshot, vendorWorkspaceResource, vendorWorkspaceSkillReferences } from '../src/vendor-workspace-snapshot.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const sha256 = (data: string) => createHash('sha256').update(data).digest('hex')
const sourceRevision = 'a'.repeat(40)
const version = '0.1.5-prototype'

function snapshot() {
  const root = mkdtempSync(join(tmpdir(), 'vendor-snapshot-'))
  roots.push(root)
  const content = {
    'AGENTS.md': '# Project instructions\n',
    'CLAUDE.md': '@AGENTS.md\n',
    '.agents/skills/produce-mcu-knowledge/SKILL.md': '# Project Skill\n',
    '.agents/skills/produce-mcu-clock/SKILL.md': '# Clock Skill\n',
    '.agents/skills/produce-mcu-peripheral/SKILL.md': '# Peripheral Skill\n',
    ...Object.fromEntries(vendorWorkspaceSkillReferences.map(path => [path, '# Reference\n'])),
    '.gitignore': '/build/\n',
    'README.md': '# Sample\n',
    'vendor.json': '{"vendor":"vendor"}',
    'package.json': '{}',
    'docs/vendor-production.md': '# Guide\n',
    'examples/minimal-series/verify.mjs': 'export {}\n',
    'templates/series/module.json': '{}',
    'tools/vendor-knowledge/prepare.mjs': 'export {}\n',
    'tools/build/pack-release.mjs': 'export {}\n',
    'tools/build/pack-studio-assets.mjs': 'export {}\n',
    'tools/build/revision.mjs': 'export {}\n',
    'tools/build/publish-release.mjs': 'export {}\n',
    'tools/build/lib/release-platforms.mjs': 'export {}\n',
    'tools/build/lib/vendor-version.mjs': 'export {}\n',
    'tools/build/lib/studio-archive.mjs': 'export {}\n',
    'tools/build/lib/gitcode-release.mjs': 'export {}\n',
    'vendors/vendor/project-generate/template.json': '{}',
    'viewer/index.html': '<html></html>',
  }
  const files = Object.entries(content).map(([path, data]) => {
    const full = join(root, path)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, data)
    return { path, bytes: Buffer.byteLength(data), sha256: sha256(data) }
  })
  const writeManifest = (entries = files) => {
    const json = JSON.stringify({ format: 'mcu-vendor-workspace-template/1', sourceRevision, version, toolsInterfaceVersion: 1, files: entries })
    writeFileSync(join(root, 'workspace-template.json'), json)
    return { version, sourceRevision, manifestSha256: sha256(json) }
  }
  return { root, files, pin: writeManifest(), writeManifest }
}

it('validates the pin and returns verified bytes for materialization', () => {
  const { root, pin } = snapshot()
  const verified = readVendorWorkspaceSnapshot(root, pin)
  expect(verified.pin).toEqual(pin)
  expect(verified.files.get('docs/vendor-production.md')?.toString()).toBe('# Guide\n')
  expect(() => readVendorWorkspaceSnapshot(root, { ...pin, manifestSha256: '0'.repeat(64) })).toThrow('workspace-template.json')
  expect(() => readVendorWorkspaceSnapshot(root, { ...pin, sourceRevision: 'b'.repeat(40) })).toThrow('sourceRevision')
})

it('validates the exact template checked into the desktop resources', () => {
  const root = fileURLToPath(new URL(`../resources/${vendorWorkspaceResource}/`, import.meta.url))
  const verified = readVendorWorkspaceSnapshot(root, bundledVendorWorkspacePin)
  expect(verified.files.has('docs/vendor-production.md')).toBe(true)
})

it('rejects a template whose pinned manifest omits a default Skill reference', () => {
  const { root, files, writeManifest } = snapshot()
  const path = '.agents/skills/produce-mcu-knowledge/references/series-foundation.md'
  rmSync(join(root, path))
  const pin = writeManifest(files.filter(file => file.path !== path))
  expect(() => readVendorWorkspaceSnapshot(root, pin)).toThrow(path)
})

it.each(['missing', 'changed', 'added'] as const)('identifies %s files by path', (kind) => {
  const { root, pin } = snapshot()
  const path = kind === 'added' ? 'extra.md' : 'docs/vendor-production.md'
  if (kind === 'missing') rmSync(join(root, path))
  else writeFileSync(join(root, path), kind === 'changed' ? '# Other\n' : 'extra')
  expect(() => readVendorWorkspaceSnapshot(root, pin)).toThrow(path)
})

it.each(['../outside.md', '.git/config', 'DOCS/extra.md'])('rejects an invalid manifest entry %s', (path) => {
  const { root, files, writeManifest } = snapshot()
  const pin = writeManifest([...files, { path, bytes: 0, sha256: sha256('') }])
  expect(() => readVendorWorkspaceSnapshot(root, pin)).toThrow(path)
})

it('rejects a directory link even with matching bytes behind it', () => {
  const { root, pin } = snapshot()
  const outside = mkdtempSync(join(tmpdir(), 'vendor-snapshot-link-'))
  roots.push(outside)
  writeFileSync(join(outside, 'vendor-production.md'), '# Guide\n')
  rmSync(join(root, 'docs'), { recursive: true })
  symlinkSync(outside, join(root, 'docs'), process.platform === 'win32' ? 'junction' : 'dir')
  expect(() => readVendorWorkspaceSnapshot(root, pin)).toThrow(/docs.*链接/u)
})
