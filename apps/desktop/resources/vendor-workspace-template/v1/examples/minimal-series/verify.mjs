import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const example = fileURLToPath(new URL('.', import.meta.url))
const workspace = fileURLToPath(new URL('../../', import.meta.url))
const buildRoot = join(workspace, 'build/example')
mkdirSync(buildRoot, { recursive: true })
const runDir = mkdtempSync(join(buildRoot, 'run-'))
const sandbox = join(runDir, 'workspace')
const series = 'mcu/example/minimal'
const module = JSON.parse(readFileSync(join(example, 'series/module.json'), 'utf8'))
const template = JSON.parse(readFileSync(join(example, 'template.json'), 'utf8'))
const [{ part, packageName, library, toolchain, sdkVersion, devicePack, series: supportedSeries }] = template.supports
assert.equal(template.vendor, module.vendor)
assert.equal(supportedSeries, module.series)
assert.ok(module.parts.some(entry => entry.id === part && entry.package === packageName))
const expected = JSON.parse(readFileSync(join(example, 'expected-pin.json'), 'utf8'))
const task = 'usart-tx'
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2) + '\n')

function run(script, ...args) {
  const result = spawnSync(process.execPath, [join(sandbox, script), ...args], {
    cwd: sandbox, encoding: 'utf8'
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, script + '\n' + result.stdout + result.stderr)
  return result.stdout.trim()
}

mkdirSync(join(sandbox, 'knowledge', series), { recursive: true })
cpSync(join(workspace, 'tools'), join(sandbox, 'tools'), { recursive: true })
cpSync(join(example, 'series'), join(sandbox, 'knowledge', series), { recursive: true })
const referenceTools = join(example, 'reference/tools')
if (existsSync(referenceTools)) cpSync(referenceTools, join(sandbox, 'tools'), { recursive: true })
cpSync(join(example, 'reference/vendors'), join(sandbox, 'vendors'), { recursive: true })
const vendor = JSON.parse(readFileSync(join(workspace, 'vendor.json'), 'utf8'))
writeJson(join(sandbox, 'vendor.json'), { ...vendor, vendor: module.vendor, name: 'Synthetic example vendor' })

const sources = join(example, 'sources')
const binding = { packageId: 'example.minimal', packageVersion: module.skill.version, device: part, package: packageName }
const foundation = join(runDir, 'foundation')
const foundationConfirmation = join(runDir, 'synthetic-baseline-confirmation.json')
const seriesDirectory = join(sandbox, 'knowledge', series)
const registry = JSON.parse(readFileSync(join(seriesDirectory, 'sources.json'), 'utf8'))
const baselineFile = join(seriesDirectory, 'coverage-baseline.json')
const { target } = JSON.parse(readFileSync(baselineFile, 'utf8'))
const baseScope = ['--series', series, '--scope', 'series']
writeJson(foundationConfirmation, {
  format: 'mcu-vendor-coverage-confirmation/1', target, verdict: 'confirmed',
  coverageBaselineDigest: createHash('sha256').update(readFileSync(baselineFile)).digest('hex'),
  sourceDigests: Object.fromEntries(registry.sources.filter(({ id }) => module.seriesBuild.inputs.sourceIds.includes(id))
    .map(({ id, sha256, digest }) => [id, digest ?? 'sha256:' + sha256])),
  reviewer: 'Synthetic regression fixture', reviewedAt: '2000-01-01T00:00:00.000Z',
})
run('tools/vendor-knowledge/prepare.mjs', ...baseScope, '--preview', '--coverage-confirmation', foundationConfirmation,
  '--sources-root', sources, '--run-dir', foundation)
run('tools/build/build.mjs', ...baseScope, '--sources-root', sources, '--run-dir', foundation)
const foundationCandidate = join(foundation, 'candidate', module.skill.skill_id)
const foundationReview = join(foundation, 'review.json')
const foundationViewerUrl = run('tools/vendor-knowledge/review.mjs', '--series', series, '--run-dir', foundation,
  '--viewer-dir', join(workspace, 'viewer')).split(/\r?\n/u).at(-1)
const foundationBatch = JSON.parse(readFileSync(foundationReview, 'utf8'))
assert.deepEqual(foundationBatch.payload.issues, [])
const foundationReviewConfirmation = join(foundation, 'synthetic-review-confirmation.json')
writeJson(foundationReviewConfirmation, {
  format: 'mcu-vendor-review-confirmation/2', reviewDigest: foundationBatch.reviewDigest, scope: foundationBatch.payload.scope,
  verdict: 'confirmed', reviewer: 'Synthetic regression fixture', reviewedAt: '2000-01-01T00:00:00.000Z',
  note: 'Compared synthetic products, both package tables, AF and the clock edge.',
})
const foundationArchive = JSON.parse(run('tools/build/pack-release.mjs', ...baseScope, '--preview', '--skill-dir', foundationCandidate,
  '--review-run', foundation, '--review-confirmation', foundationReviewConfirmation, '--out', join(runDir, 'release'),
  '--reviews', join(runDir, 'no-studio-reviews.json')))
const foundationQuery = require(join(foundationCandidate, 'query.cjs')).query
const foundationKnowledge = join(foundationCandidate, 'references/knowledge')
const baseBinding = { ...binding, packageVersion: module.seriesBuild.skill.version }
const secondPart = { device: 'EXAMPLE-M0-L', package: 'QFN16' }
assert.equal(foundationQuery(foundationKnowledge, { ...baseBinding, ...secondPart, action: 'pin', pad: 'PA2' }).data.number, 5)
assert.equal(foundationQuery(foundationKnowledge, { ...baseBinding, action: 'parameters', instance: 'USART1' }).status, 'not_covered')
assert.deepEqual(foundationBatch.payload.scope.parts, ['EXAMPLE-M0', 'EXAMPLE-M0-L'])

const production = join(runDir, 'production')
run('tools/vendor-knowledge/prepare.mjs', '--series', series, '--part', part, '--package', packageName,
  '--task', task, '--sources-root', sources, '--run-dir', production)
run('tools/build/build.mjs', '--series', series, '--sources-root', sources, '--run-dir', production)
const candidate = join(production, 'candidate', module.skill.skill_id)
const knowledge = join(candidate, 'references/knowledge')
const result = require(join(candidate, 'query.cjs')).query(knowledge, { ...binding, action: 'pin', pad: expected.pad })
assert.equal(result.status, 'ok')
const query = { pad: result.data.pad, number: result.data.number, ...result.data.functions[0] }
assert.deepEqual(query, expected)

const review = join(production, 'review.json')
const viewerUrl = run('tools/vendor-knowledge/review.mjs', '--run-dir', production, '--viewer-dir', join(workspace, 'viewer'))
  .split(/\r?\n/u).at(-1)
const batch = JSON.parse(readFileSync(review, 'utf8'))
assert.deepEqual(batch.payload.issues, [])
assert.deepEqual(batch.payload.pins.map(({ pad, number, signal, af }) => ({ pad, number, signal, af })), [expected])
const confirmation = join(production, 'confirmation.json')
writeJson(confirmation, {
  format: 'mcu-vendor-review-confirmation/1', reviewDigest: batch.reviewDigest,
  scope: { series: module.series, part, package: packageName, taskId: task, instance: 'USART1' },
  verdict: 'confirmed', reviewer: 'Synthetic regression fixture', reviewedAt: '2000-01-01T00:00:00.000Z',
  note: 'Automated fixture comparison of the synthetic source row and the resulting Viewer batch.'
})
const archive = JSON.parse(run('tools/build/pack-release.mjs', '--series', series, '--skill-dir', candidate,
  '--review-run', production, '--review-confirmation', confirmation, '--out', join(runDir, 'release'),
  '--reviews', join(runDir, 'no-studio-reviews.json')))

const projectRoot = join(runDir, 'project')
const request = join(runDir, 'project-request.json')
const { contents } = JSON.parse(readFileSync(join(foundationCandidate, 'references/sources/manifest.json'), 'utf8'))
const profile = JSON.parse(readFileSync(join(foundationKnowledge, 'project/profiles', module.series + '.json'), 'utf8'))
assert.equal(contents.sdk.version, sdkVersion)
assert.equal(profile.codegen.mdk.packId, devicePack)
writeJson(request, {
  contractVersion: 'project-generate/1', part, series: module.series, package: packageName,
  sdkRoot: join(foundationCandidate, contents.sdk.root), sdkVersion, library, toolchain,
  projectName: 'demo', projectRoot, driverCopy: 'all'
})
const pack = 'vendors/example/project-generate'
const generate = (command, ...args) => JSON.parse(run(pack + '/engine/cli.mjs', command,
  '--request', request, '--pack', join(sandbox, pack), '--data', foundationKnowledge, ...args))
const plan = generate('plan')
const create = generate('create', '--expected-plan-hash', plan.planHash)
const verify = generate('verify', '--expected-plan-hash', plan.planHash)
for (const receipt of [plan, create, verify]) {
  writeJson(join(runDir, 'project-' + receipt.command + '.json'), receipt)
  assert.equal(receipt.status, 'ok', JSON.stringify(receipt, null, 2))
}

const report = { ...archive, candidate, query, review, viewerUrl, projectRoot, projectVerification: join(runDir, 'project-verify.json'),
  foundation: { ...foundationArchive, candidate: foundationCandidate, review: foundationReview, viewerUrl: foundationViewerUrl } }
writeJson(join(runDir, 'summary.json'), report)
console.log(JSON.stringify(report, null, 2))
