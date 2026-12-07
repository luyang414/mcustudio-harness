import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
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
cpSync(join(example, 'reference/tools'), join(sandbox, 'tools'), { recursive: true })
cpSync(join(example, 'reference/vendors'), join(sandbox, 'vendors'), { recursive: true })
const vendor = JSON.parse(readFileSync(join(workspace, 'vendor.json'), 'utf8'))
writeJson(join(sandbox, 'vendor.json'), { ...vendor, vendor: module.vendor, name: 'Synthetic example vendor' })

const sources = join(example, 'sources')
const production = join(runDir, 'production')
run('tools/vendor-knowledge/prepare.mjs', '--series', series, '--part', part, '--package', packageName,
  '--task', task, '--sources-root', sources, '--run-dir', production)
run('tools/build/build.mjs', '--series', series, '--sources-root', sources, '--run-dir', production)
const candidate = join(production, 'candidate', module.skill.skill_id)
const knowledge = join(candidate, 'references/knowledge')
const binding = { packageId: 'example.minimal', packageVersion: module.skill.version, device: part, package: packageName }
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
const { contents } = JSON.parse(readFileSync(join(candidate, 'references/sources/manifest.json'), 'utf8'))
const profile = JSON.parse(readFileSync(join(knowledge, 'project/profiles', module.series + '.json'), 'utf8'))
assert.equal(contents.sdk.version, sdkVersion)
assert.equal(profile.codegen.mdk.packId, devicePack)
writeJson(request, {
  contractVersion: 'project-generate/1', part, series: module.series, package: packageName,
  sdkRoot: join(candidate, contents.sdk.root), sdkVersion, library, toolchain,
  projectName: 'demo', projectRoot, driverCopy: 'all'
})
const pack = 'vendors/puya/project-generate'
const generate = (command, ...args) => JSON.parse(run(pack + '/engine/cli.mjs', command,
  '--request', request, '--pack', join(sandbox, pack), '--data', knowledge, ...args))
const plan = generate('plan')
const create = generate('create', '--expected-plan-hash', plan.planHash)
const verify = generate('verify', '--expected-plan-hash', plan.planHash)
for (const receipt of [plan, create, verify]) {
  writeJson(join(runDir, 'project-' + receipt.command + '.json'), receipt)
  assert.equal(receipt.status, 'ok', JSON.stringify(receipt, null, 2))
}

const report = { ...archive, candidate, query, review, viewerUrl, projectRoot, projectVerification: join(runDir, 'project-verify.json') }
writeJson(join(runDir, 'summary.json'), report)
console.log(JSON.stringify(report, null, 2))
