/**
 * 将已有 Skill 目录打包成 mcustudio-knowledge-skill/0.1。
 *
 * 用法：
 *   node scripts/pack-knowledge-skill.cjs <source-skill-dir> <output-parent> <metadata.json>
 *
 * metadata.json 至少包含：
 *   skill_id, package_id, version, title, domain, vendor, subject, target, capabilities
 *
 * 输出目录为 <output-parent>/<skill_id>/。源目录不改动。
 */
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')

const HEX = /^[a-f0-9]{64}$/u
const SKILL_ID = /^kb-(?:mcu|motor|display|sensor|power|rf|board|protocol)-[a-z0-9]+(?:-[a-z0-9]+)+$/u
const FORMAT = 'mcustudio-knowledge-skill/0.1'
const DISTRIBUTIONS = new Set(['local_only', 'distributable'])

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function digest(value) {
  return `sha256:${createHash('sha256').update(canonical(value), 'utf8').digest('hex')}`
}

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

function filesOf(root) {
  const files = []
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        visit(full)
      } else {
        const relative = path.relative(root, full).replace(/\\/g, '/')
        if (relative !== 'manifest.json') {
          files.push({ path: relative, sha256: sha256(full), bytes: fs.statSync(full).size })
        }
      }
    }
  }
  visit(root)
  return files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0)
}

function bundleSource(sourceId, source, files) {
  assert.equal(typeof source.original, 'string', `source path is missing: ${sourceId}`)
  const sourcePath = `references/sources/${source.original}`
  let sourceSha256
  if (source.kind === 'sdk') {
    const prefix = `${sourcePath}/`
    const members = files.filter(file => file.path.startsWith(prefix))
    assert.ok(members.length > 0, `SDK source is missing: ${sourceId}`)
    const tree = createHash('sha256')
    for (const file of members) {
      tree.update(`${file.path.slice(prefix.length)}\t${file.bytes}\t${file.sha256}\n`, 'utf8')
    }
    sourceSha256 = `sha256-tree:${tree.digest('hex')}`
  } else {
    const file = files.find(file => file.path === sourcePath)
    assert.ok(file, `source file is missing: ${sourceId}`)
    sourceSha256 = `sha256:${file.sha256}`
  }
  return { ...source, source_id: sourceId, path: sourcePath, sha256: sourceSha256 }
}

function readFrontmatterName(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(text)
  if (!match) return undefined
  const line = match[1].split(/\r?\n/u).find(value => value.trimStart().startsWith('name:'))
  return line?.replace(/^\s*name:\s*/u, '').trim()
}

function replaceFrontmatterName(text, skillId) {
  assert.match(text, /^---\r?\n[\s\S]*?\r?\n---/u, 'SKILL.md 缺少 frontmatter')
  return text.replace(/^---\r?\n([\s\S]*?)\r?\n---/u, (block, body) => {
    const next = body.split(/\r?\n/u).map(line =>
      line.trimStart().startsWith('name:') ? `name: ${skillId}` : line)
    return `---\n${next.join('\n')}\n---`
  })
}

function validateBinding(binding) {
  assert.equal(binding?.format, 'vendor-query-binding/1', 'query_binding.format is invalid')
  for (const key of ['request', 'response']) {
    assert.ok(Array.isArray(binding[key]) && binding[key].length > 0, `query_binding.${key} must be a non-empty array`)
    assert.ok(binding[key].every((field) => typeof field === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/u.test(field)),
      `query_binding.${key} has an invalid field`)
  }
}

function main() {
  const [sourceArg, parentArg, metadataArg] = process.argv.slice(2)
  assert.ok(sourceArg && parentArg && metadataArg,
    'Usage: node scripts/pack-knowledge-skill.cjs <source-skill-dir> <output-parent> <metadata.json>')
  const source = fs.realpathSync(sourceArg)
  const parent = fs.realpathSync(parentArg)
  const metadata = JSON.parse(fs.readFileSync(metadataArg, 'utf8'))
  assert.match(metadata.skill_id ?? '', SKILL_ID, 'invalid skill_id')
  assert.match(metadata.version ?? '', /^[0-9][0-9A-Za-z._+-]{0,63}$/u, 'invalid version')
  assert.ok(metadata.domain && metadata.vendor && metadata.subject && metadata.title, 'metadata is incomplete')
  assert.equal(metadata.skill_id, `kb-${metadata.domain}-${metadata.vendor}-${metadata.subject}`,
    'skill_id must equal kb-<domain>-<vendor>-<subject>')
  assert.ok(Array.isArray(metadata.capabilities)
    && metadata.capabilities.every((value) => typeof value === 'string' && value === value.toLowerCase()),
  'capabilities must be a lowercase string array')
  assert.ok(metadata.target && typeof metadata.target === 'object', 'target is required')
  assert.ok(typeof metadata.target.kind === 'string' && metadata.target.kind !== '', 'target.kind is required')
  assert.equal(metadata.target.vendor, metadata.vendor, 'target.vendor must match vendor')
  if (metadata.domain === 'mcu') {
    assert.ok(['mcu-series', 'mcu-device'].includes(metadata.target.kind), 'mcu target.kind must be mcu-series or mcu-device')
    if (metadata.target.kind === 'mcu-series') {
      assert.ok(typeof metadata.target.series === 'string' && metadata.target.series !== '', 'target.series is required')
      assert.ok(Array.isArray(metadata.target.parts) && metadata.target.parts.length > 0, 'target.parts is required')
    } else {
      assert.ok(typeof metadata.target.part === 'string' && metadata.target.part !== '', 'target.part is required')
    }
  }
  if (metadata.capabilities.length === 0) {
    assert.ok(metadata.domain === 'mcu' && metadata.target.kind === 'mcu-series',
      'empty capabilities require an MCU series')
    const coveragePath = path.join(source, 'references', 'knowledge', 'coverage.json')
    assert.ok(fs.existsSync(coveragePath), 'empty capabilities require coverage.json')
    const coverage = JSON.parse(fs.readFileSync(coveragePath, 'utf8'))
    assert.ok(coverage?.format === 'mcu-coverage-sample/1' && Array.isArray(coverage.items) && coverage.items.length === 0,
      'empty capabilities require coverage.json with empty items')
  }
  assert.ok(DISTRIBUTIONS.has(metadata.distribution), 'distribution must be local_only or distributable')
  assert.ok(typeof metadata.license === 'string' && metadata.license.trim() !== '', 'license is required')
  if (metadata.query_binding !== undefined) validateBinding(metadata.query_binding)
  assert.ok(!fs.existsSync(path.join(parent, metadata.skill_id)), `output already exists: ${path.join(parent, metadata.skill_id)}`)

  const staging = fs.mkdtempSync(path.join(parent, '.pack-knowledge-skill-'))
  try {
    const target = path.join(staging, metadata.skill_id)
    fs.cpSync(source, target, { recursive: true })
    const skillFile = path.join(target, 'SKILL.md')
    assert.ok(fs.existsSync(skillFile), 'source skill has no SKILL.md')
    fs.writeFileSync(skillFile, replaceFrontmatterName(fs.readFileSync(skillFile, 'utf8'), metadata.skill_id), 'utf8')
    assert.equal(readFrontmatterName(fs.readFileSync(skillFile, 'utf8')), metadata.skill_id)

    const sourceManifestPath = path.join(target, 'references', 'sources', 'manifest.json')
    const sourceManifest = fs.existsSync(sourceManifestPath)
      ? JSON.parse(fs.readFileSync(sourceManifestPath, 'utf8')) : undefined
    const files = filesOf(target)
    const sources = sourceManifest && sourceManifest.sources && typeof sourceManifest.sources === 'object'
      ? Object.entries(sourceManifest.sources).map(([sourceId, source]) => bundleSource(sourceId, source, files))
      : []
    const hasQuery = fs.existsSync(path.join(target, 'query.cjs'))
    if (hasQuery) assert.ok(metadata.query_binding !== undefined, 'query_binding is required when query.cjs exists')

    const manifest = {
      format: FORMAT,
      skill_id: metadata.skill_id,
      package_id: metadata.package_id,
      version: metadata.version,
      title: metadata.title,
      domain: metadata.domain,
      vendor: metadata.vendor,
      subject: metadata.subject,
      target: metadata.target,
      entry: 'SKILL.md',
      ...(fs.existsSync(path.join(target, 'query.cjs'))
        ? {
            query: {
              runtime: 'node',
              entry: 'query.cjs',
              protocol: metadata.query_protocol ?? 'vendor-query/1',
              binding: metadata.query_binding
            }
          }
        : {}),
      capabilities: [...metadata.capabilities],
      license: metadata.license,
      distribution: metadata.distribution,
      ...(metadata.generator === undefined ? {} : { generator: metadata.generator }),
      ...(sources.length > 0 ? { sources } : {}),
      files,
    }
    manifest.content_fingerprint = digest(manifest)
    fs.writeFileSync(path.join(target, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    fs.renameSync(target, path.join(parent, metadata.skill_id))
    console.log(JSON.stringify({
      path: path.join(parent, metadata.skill_id),
      skill_id: manifest.skill_id,
      version: manifest.version,
      files: manifest.files.length,
      content_fingerprint: manifest.content_fingerprint,
    }, null, 2))
  } finally {
    fs.rmSync(staging, { recursive: true, force: true })
  }
}

main()
