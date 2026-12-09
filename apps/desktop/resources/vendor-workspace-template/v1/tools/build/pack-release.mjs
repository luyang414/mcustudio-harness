#!/usr/bin/env node
/**
 * 旧版系列/专项复核打包入口，仅保留给带 --scope 的历史复核流程使用。
 * 新发布流程使用 pack-studio-assets.mjs 和 publish-release.mjs；不再从 package.json 暴露此命令。
 *
 * 用法：node tools/build/pack-release.mjs --series <domain/vendor/series> [--skill-dir <dir>] [--out <dir>]
 * 产物：build/release/<skill_id>-<version>.zip、.sha256
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyProductionReview } from './lib/production-review.mjs'
import { writeZipArchive } from './lib/zip-archive.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..')
const args = process.argv.slice(2)
const argOf = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}
const seriesRel = argOf('--series')
if (!seriesRel) {
  console.error('--series is required (domain/vendor/series)')
  process.exit(1)
}
const moduleRoot = resolve(repoRoot, 'knowledge', seriesRel)
const moduleJson = JSON.parse(readFileSync(join(moduleRoot, 'module.json'), 'utf8'))
const scope = argOf('--scope')
const preview = args.includes('--preview')
if (scope !== undefined && (!['series', 'peripheral'].includes(scope) || !moduleJson.production)) {
  console.error('--scope requires a registered production series or peripheral')
  process.exit(1)
}
const skillId = moduleJson.skill.skill_id
const skillDir = resolve(argOf('--skill-dir', join(repoRoot, 'build', 'knowledge-skills', skillId)))
try {
  verifyProductionReview({
    series: seriesRel, module: moduleJson, moduleRoot, skillDir,
    runDir: argOf('--review-run'), confirmation: argOf('--review-confirmation'), scope, preview, signature: argOf('--review-signature')
  })
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
const manifestPath = join(skillDir, 'manifest.json')
if (!existsSync(manifestPath)) {
  console.error(`missing build output: ${manifestPath}`)
  process.exit(1)
}
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
if (manifest.skill_id !== skillId || manifest.target?.series !== moduleJson.series) {
  console.error(`built knowledge pack must match ${skillId} (${moduleJson.series})`)
  process.exit(1)
}
const version = manifest.version
const releaseDir = resolve(argOf('--out', join(repoRoot, 'build', 'release')))
const archiveName = `${skillId}-${version}.zip`
const archivePath = join(releaseDir, archiveName)
mkdirSync(releaseDir, { recursive: true })
const { files: fileCount } = writeZipArchive({ root: skillDir, prefix: skillId, archivePath })
const bytes = readFileSync(archivePath)
const digest = createHash('sha256').update(bytes).digest('hex')
writeFileSync(`${archivePath}.sha256`, `${digest}  ${archiveName}\n`, 'utf8')
console.log(JSON.stringify({ archive: archivePath, sha256: digest, bytes: bytes.length, files: fileCount }, null, 2))
