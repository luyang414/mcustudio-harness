#!/usr/bin/env node
/**
 * 提升知识包或工程模板的内部修订号。
 *
 * 用法：
 *   node tools/build/revision.mjs --series <domain/vendor/series>
 *   node tools/build/revision.mjs --template
 *
 * 首次发布保持基础版本不变；只有仓库根 vendor-catalog.json 已登记同一基础
 * 版本时，才自动提升到下一个 +N。正文版本与 data/manifest.json 同步更新。
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { nextVendorVersion } from './lib/vendor-version.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..')
const { values } = parseArgs({
  options: {
    series: { type: 'string' },
    template: { type: 'boolean' },
    catalog: { type: 'string', default: join(repoRoot, 'vendor-catalog.json') },
    help: { type: 'boolean', short: 'h' },
  },
})

if (values.help) {
  console.log('用法：node tools/build/revision.mjs --series <domain/vendor/series>\n'
    + '      node tools/build/revision.mjs --template')
  process.exit(0)
}
if (values.template === true && values.series !== undefined) {
  throw new Error('--series 与 --template 互斥，请分开执行')
}
if (values.template !== true && !values.series) {
  const vendorRoot = join(repoRoot, 'knowledge', 'mcu', JSON.parse(readFileSync(join(repoRoot, 'vendor.json'), 'utf8')).vendor ?? '')
  const candidates = existsSync(vendorRoot)
    ? readdirSync(vendorRoot, { withFileTypes: true }).filter(entry => entry.isDirectory()
      && existsSync(join(vendorRoot, entry.name, 'module.json'))).map(entry => entry.name)
    : []
  if (candidates.length !== 1) throw new Error('需要 --series <domain/vendor/series>（仅在厂商仓只有一个系列时可省略）或 --template')
  values.series = `mcu/${JSON.parse(readFileSync(join(repoRoot, 'vendor.json'), 'utf8')).vendor}/${candidates[0]}`
}

const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')

const vendorJson = readJson(join(repoRoot, 'vendor.json'))
if (vendorJson.format !== 'mcu-vendor-workspace/1' || typeof vendorJson.vendor !== 'string') {
  throw new Error('vendor.json 格式无效')
}

const catalogPath = resolve(values.catalog)
let catalog
if (existsSync(catalogPath)) {
  catalog = readJson(catalogPath)
  if (catalog.format !== 'mcustudio-vendor-catalog/1' || !Array.isArray(catalog.entries)) {
    throw new Error('vendor-catalog.json 格式无效')
  }
  if (catalog.vendor?.id !== vendorJson.vendor) throw new Error('vendor-catalog.json 的厂商身份与 vendor.json 不一致')
} else {
  catalog = {
    format: 'mcustudio-vendor-catalog/1',
    vendor: { id: vendorJson.vendor, name: vendorJson.name },
    entries: [],
  }
}

function nextVersion(current, kind) {
  const versions = catalog.entries
    .filter(entry => entry?.kind === kind && typeof entry.version === 'string')
    .map(entry => entry.version)
  return nextVendorVersion(current, versions)
}

if (values.template === true) {
  const templatePath = join(repoRoot, 'vendors', vendorJson.vendor, 'project-generate', 'template.json')
  const template = readJson(templatePath)
  const previous = template.version
  const next = nextVersion(previous, 'project-template')
  if (next !== previous) {
    template.version = next
    writeJson(templatePath, template)
  }
  console.log(JSON.stringify({ format: 'mcu-vendor-revision/1', mode: 'template', previousVersion: previous, nextVersion: next, files: next === previous ? [] : [templatePath] }, null, 2))
  process.exit(0)
}

const moduleRoot = resolve(repoRoot, 'knowledge', values.series)
const moduleJson = readJson(join(moduleRoot, 'module.json'))
if (moduleJson.vendor !== vendorJson.vendor) throw new Error('module.json 的厂商身份与 vendor.json 不一致')
const dataManifestPath = join(moduleRoot, 'data', 'manifest.json')
const dataManifest = readJson(dataManifestPath)
const previous = moduleJson.skill.version
if (dataManifest.version !== previous) {
  throw new Error(`module version ${previous} does not match data manifest ${dataManifest.version}`)
}
const next = nextVersion(previous, 'knowledge')
if (next !== previous) {
  moduleJson.skill.version = next
  dataManifest.version = next
  writeJson(join(moduleRoot, 'module.json'), moduleJson)
  writeJson(dataManifestPath, dataManifest)
}
console.log(JSON.stringify({ format: 'mcu-vendor-revision/1', mode: 'knowledge', previousVersion: previous, nextVersion: next, files: next === previous ? [] : [join(moduleRoot, 'module.json'), dataManifestPath] }, null, 2))
