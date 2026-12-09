#!/usr/bin/env node
/**
 * 把 build/knowledge-skills/<skill_id>/ 打成可交付 ZIP，并写 SHA-256 与本地 catalog。
 *
 * 用法：node tools/build/pack-release.mjs --series <domain/vendor/series> [--skill-dir <dir>] [--out <dir>] [--reviews <file>]
 * 产物：build/release/<skill_id>-<version>.zip、.sha256、catalog.json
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
const queryPath = join(skillDir, 'query.cjs')
if (!existsSync(queryPath)) {
  console.error(`missing query runtime: ${queryPath}`)
  process.exit(1)
}
const querySha256 = createHash('sha256').update(readFileSync(queryPath)).digest('hex')
const reviewsPath = argOf('--reviews', process.env.KNOWLEDGE_REVIEWS)
let queryReviewed = false
if (reviewsPath && existsSync(reviewsPath)) {
  try {
    const reviews = JSON.parse(readFileSync(reviewsPath, 'utf8'))
    queryReviewed = (reviews.reviews ?? []).some((review) =>
      review.skill_id === skillId &&
      review.version === version &&
      review.content_fingerprint === manifest.content_fingerprint &&
      review.query_sha256 === querySha256 &&
      (review.scope === 'query' || review.scope === 'all'))
  } catch {
    queryReviewed = false
  }
}
const releaseDir = resolve(argOf('--out', join(repoRoot, 'build', 'release')))
const archiveName = `${skillId}-${version}.zip`
const archivePath = join(releaseDir, archiveName)
const previousCatalogPath = join(releaseDir, 'catalog.json')
let previous = null
if (existsSync(previousCatalogPath)) {
  try {
    previous = JSON.parse(readFileSync(previousCatalogPath, 'utf8'))
  } catch {
    previous = null
  }
  if (previous === null || !Array.isArray(previous.skills)) {
    console.error('release conflict: existing catalog is unreadable or invalid')
    process.exit(1)
  }
}
const previousSkills = Array.isArray(previous?.skills) ? previous.skills : []
const sameVersion = previousSkills.find((entry) => entry.skill_id === skillId && entry.version === version)
if (sameVersion && (sameVersion.content_fingerprint !== manifest.content_fingerprint || sameVersion.query_sha256 !== querySha256)) {
  console.error(`release conflict: ${skillId}@${version} already has a different content fingerprint or query hash`)
  process.exit(1)
}
if (!sameVersion && existsSync(archivePath)) {
  console.error(`release conflict: ${archiveName} exists without a matching catalog entry`)
  process.exit(1)
}

mkdirSync(releaseDir, { recursive: true })

const { files: fileCount } = writeZipArchive({
  root: skillDir,
  prefix: skillId,
  archivePath
})

const bytes = readFileSync(archivePath)
const digest = createHash('sha256').update(bytes).digest('hex')
writeFileSync(`${archivePath}.sha256`, `${digest}  ${archiveName}\n`, 'utf8')
const currentEntry = {
  skill_id: skillId,
  version,
  domain: manifest.domain,
  vendor: manifest.vendor,
  subject: manifest.subject,
  title: manifest.title,
  target: manifest.target,
  capabilities: manifest.capabilities,
  license: manifest.license,
  distribution: manifest.distribution,
  source: skillId,
  content_fingerprint: manifest.content_fingerprint,
  query_sha256: querySha256,
  archive: archiveName,
  sha256: `sha256:${digest}`,
  bytes: bytes.length,
  queryReviewed,
  ...(scope === undefined ? {} : { reviewStatus: preview ? 'preview' : 'signed' }),
}
const nextSkills = previousSkills.filter((entry) => !(entry.skill_id === skillId && entry.version === version))
nextSkills.push(currentEntry)
const catalog = {
  format: 'mcustudio-knowledge-catalog/0.1',
  skills: nextSkills
}
writeFileSync(join(releaseDir, 'catalog.json'), `${JSON.stringify(catalog, null, 2)}\n`, 'utf8')
console.log(JSON.stringify({ archive: archivePath, sha256: digest, bytes: bytes.length, files: fileCount }, null, 2))
