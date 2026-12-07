/**
 * 从随包来源生成器件知识包的 contents 投影。
 *
 * 输入是 bundle-skill.cjs 已完成复制的 references/sources 目录及其 manifest.json。
 * 输出只保留发布契约声明的字段：documents[]、sdk、devicePacks[]。
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const VERSION = /(\d+\.\d+\.\d+)/u

function assertInside(root, candidate, label) {
  const relative = path.relative(root, candidate)
  assert.ok(relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative),
    `${label} escapes the sources root: ${candidate}`)
}

function parsePackFile(name) {
  const mdk = /^(.+)\.(\d+\.\d+\.\d+)\.pack$/u.exec(name)
  if (mdk) return { id: mdk[1], version: mdk[2] }
  const iar = /^(.+?)[_-][vV]?(\d+\.\d+\.\d+)\.zip$/u.exec(name)
  if (iar) return { id: iar[1], version: iar[2] }
  return undefined
}

function listPacks(directory, format) {
  if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) return []
  return fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith(format))
    .map(entry => {
      const parsed = parsePackFile(entry.name)
      assert.ok(parsed !== undefined, `cannot derive device pack identity from ${entry.name}`)
      return { ...parsed, file: entry.name }
    })
    .sort((left, right) => left.file.localeCompare(right.file))
}

function devicePacks(sdkRoot) {
  const packs = []
  for (const entry of listPacks(path.join(sdkRoot, 'Packs', 'MDK'), '.pack')) {
    packs.push({ id: entry.id, version: entry.version })
  }
  for (const entry of listPacks(path.join(sdkRoot, 'Packs', 'IAR'), '.zip')) {
    packs.push({ id: entry.id, version: entry.version })
  }
  return packs
}

function buildSourceContents({ manifest, sourcesRoot, series, profile }) {
  assert.ok(manifest && typeof manifest === 'object', 'source manifest is required')
  assert.ok(typeof series === 'string' && series !== '', 'series is required')
  assert.ok(fs.existsSync(sourcesRoot), `sources root is missing: ${sourcesRoot}`)
  const sources = manifest.sources ?? {}
  const documents = []
  let sdk
  for (const [id, entry] of Object.entries(sources)) {
    const original = typeof entry.original === 'string' ? entry.original : undefined
    assert.ok(original !== undefined, `source ${id} has no original path`)
    const full = path.join(sourcesRoot, original)
    assertInside(sourcesRoot, full, `source ${id}`)
    assert.ok(fs.existsSync(full), `source ${id} is missing: ${original}`)
    if (entry.kind === 'datasheet') {
      documents.push({ kind: 'datasheet', title: `${series} 数据手册`, version: entry.version })
    } else if (entry.kind === 'reference') {
      documents.push({ kind: 'reference-manual', title: `${series} 参考手册`, version: entry.version })
    } else if (entry.kind === 'sdk') {
      assert.ok(sdk === undefined, 'source manifest declares more than one SDK')
      const base = path.basename(original)
      const detected = VERSION.exec(base)?.[1]
      assert.equal(detected, entry.version, `SDK directory version does not match manifest for ${id}`)
      const sdkRoot = path.join(sourcesRoot, original)
      assert.ok(fs.statSync(sdkRoot).isDirectory(), `SDK source is not a directory: ${original}`)
      assert.ok(fs.existsSync(path.join(sdkRoot, 'Drivers')), `SDK Drivers directory is missing: ${original}`)
      sdk = {
        version: entry.version,
        root: `references/sources/${original.replace(/\\/g, '/')}`,
        devicePacks: devicePacks(sdkRoot)
      }
    }
  }
  documents.sort((left, right) => {
    const order = { datasheet: 0, 'reference-manual': 1 }
    return (order[left.kind] ?? 9) - (order[right.kind] ?? 9)
  })
  assert.ok(sdk !== undefined, 'source manifest declares no SDK')
  const contents = {
    documents,
    sdk: { version: sdk.version, root: sdk.root },
  }
  if (profile !== undefined) {
    assert.equal(profile.series, series, 'generation profile series does not match the source')
    assert.equal(profile.sdk?.version, sdk.version, 'generation profile SDK version does not match the source')
    contents.sdk.libraries = Object.keys(profile.libraries)
    contents.sdk.toolchains = [...new Set(Object.values(profile.parts).flatMap(part =>
      Object.keys(part.startup).filter(toolchain => Object.hasOwn(part.linker, toolchain))
    ))]
  }
  if (sdk.devicePacks.length > 0) contents.devicePacks = sdk.devicePacks
  else contents.devicePacks = []
  return contents
}

module.exports = { buildSourceContents, parsePackFile, devicePacks }
