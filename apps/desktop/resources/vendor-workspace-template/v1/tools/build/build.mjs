#!/usr/bin/env node
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { buildTools, loadSeries, readJson, repoRoot, seriesArgs, skillsRoot } from './series.mjs'
import { seriesRequestFormat, seriesResultFormat } from '../vendor-knowledge/request.mjs'
import { verifySeriesCoverage } from '../vendor-knowledge/series-coverage.mjs'
import { readCoverageConfirmation, registeredRequest, registeredSeriesRequest } from '../vendor-knowledge/registration.mjs'
import { sha256 } from '../vendor-knowledge/sources.mjs'

const run = (script, ...args) => execFileSync(process.execPath, [script, ...args], { stdio: 'inherit' })

function inputRoot(option, flag, variable) {
  const value = option ?? (variable?.startsWith('env:') ? process.env[variable.slice(4)] : undefined)
  assert.ok(value, '--' + flag + ' is required')
  const directory = resolve(value)
  assert.ok(existsSync(directory) && statSync(directory).isDirectory(), '--' + flag + ' must be a directory: ' + directory)
  return realpathSync(directory)
}

async function build() {
  const args = seriesArgs({
    'sources-root': { type: 'string' }, 'template-root': { type: 'string' }, 'run-dir': { type: 'string' }, scope: { type: 'string' }, 'base-skill-dir': { type: 'string' }, out: { type: 'string' }
  })
  const { module, moduleRoot } = loadSeries(args.series, args.scope)
  const runOption = args['run-dir']
  assert.ok(runOption === undefined || module.production, '--run-dir is not supported by ' + args.series)
  const runDir = runOption === undefined ? undefined : inputRoot(runOption, 'run-dir')
  assert.ok(args.scope !== 'series' || runDir, '--scope series requires --run-dir')
  assert.ok(!runDir || args['sources-root'], '--run-dir requires an explicit --sources-root')
  assert.ok(args.scope !== 'peripheral' || runDir, '--scope peripheral requires --run-dir')
  assert.equal(Boolean(args['base-skill-dir']), args.scope === 'peripheral', '专项构建需要 --base-skill-dir')
  const baseSkillDir = args.scope === 'peripheral' ? inputRoot(args['base-skill-dir'], 'base-skill-dir') : undefined
  const sourcesRoot = inputRoot(args['sources-root'], 'sources-root', module.inputs?.rawRoot)
  assert.ok(module.inputs?.v3Root || !args['template-root'], '--template-root is not used by ' + args.series)
  const templateRoot = module.inputs?.v3Root
    ? inputRoot(args['template-root'], 'template-root', module.inputs.v3Root)
    : undefined
  assert.match(module.build?.entry ?? '', /^scripts\/[a-z0-9-]+\.mjs$/, 'invalid module build entry')
  const { buildCandidate } = await import(pathToFileURL(join(moduleRoot, module.build.entry)))
  const output = resolve(args.out ?? (runDir ? join(runDir, 'candidate') : skillsRoot))
  mkdirSync(output, { recursive: true })
  const outputRoot = realpathSync(output)
  const skillId = module.skill.skill_id
  const stage = mkdtempSync(join(outputRoot, '.' + skillId + '-'))
  const backup = join(stage, 'previous')
  const target = join(outputRoot, skillId)
  let installed = false
  let receiptStage
  try {
    let inputs
    if (runDir) {
      const requestPath = join(stage, 'parse-request.json')
      const resultPath = join(stage, 'parse-result.json')
      copyFileSync(join(runDir, 'parse-request.json'), requestPath)
      copyFileSync(join(runDir, 'parse-result.json'), resultPath)
      const requestBytes = readFileSync(requestPath)
      const request = JSON.parse(requestBytes)
      const seriesScope = request.format === seriesRequestFormat
      assert.equal(seriesScope, args.scope === 'series', '系列请求需要 --scope series')
      const registration = seriesScope
        ? registeredSeriesRequest(module, moduleRoot, readCoverageConfirmation(runDir))
        : registeredRequest(module, moduleRoot, request.target?.part, request.target?.package, request.task?.id)
      assert.deepEqual(request, registration.request, '请求与当前任务或资料登记不一致')
      assert.equal(Boolean(request.task?.basePackage), args.scope === 'peripheral', '专项请求与构建范围不符')
      if (seriesScope) {
        const result = readJson(resultPath)
        assert.equal(result.format, seriesResultFormat, '系列解析结果格式不符')
        assert.deepEqual(result.target, request.target, '系列解析目标不符')
        assert.equal(result.requestDigest, sha256(requestBytes), '系列解析摘要不符')
        verifySeriesCoverage({ target: request.target, baselineBytes: registration.baselineBytes,
          planBytes: registration.planBytes, sourceIds: request.sources.map(({ id }) => id), result: result.coverage })
      }
      inputs = { requestPath, resultPath, request, registration }
    }
    const bundle = join(stage, 'skill-bundle')
    await buildCandidate({ stage, bundle, sourcesRoot, templateRoot, baseSkillDir, module, parseInputs: inputs })
    const data = readJson(join(bundle, 'references/knowledge/manifest.json'))
    const { skill, parts, domain, vendor, series, subject } = module
    const metadata = {
      ...skill, domain, vendor, subject, package_id: data.id,
      target: { kind: 'mcu-series', vendor, series, parts: parts.map(part => part.id) },
    }
    const metadataPath = join(stage, 'metadata.json')
    writeFileSync(metadataPath, JSON.stringify(metadata, null, 2))
    run(join(repoRoot, 'tools/pack/pack-knowledge-skill.cjs'), bundle, stage, metadataPath)
    const candidate = join(stage, skillId)
    run(join(buildTools, 'verify.mjs'), '--series', args.series, '--skill-dir', candidate, ...(args.scope ? ['--scope', args.scope] : []))
    if (inputs) {
      const manifest = readJson(join(candidate, 'manifest.json'))
      receiptStage = mkdtempSync(join(runDir, '.candidate-'))
      writeFileSync(join(receiptStage, 'candidate.json'), JSON.stringify({
        format: 'mcu-vendor-candidate/1', target: inputs.request.target, task: inputs.request.task,
        requestDigest: sha256(readFileSync(inputs.requestPath)), resultDigest: sha256(readFileSync(inputs.resultPath)),
        candidatePath: target, skillId: manifest.skill_id, version: manifest.version,
        contentFingerprint: manifest.content_fingerprint
      }, null, 2) + '\n')
    }

    // Keep the previous candidate available until the new one has passed verification.
    const lock = join(outputRoot, '.' + skillId + '.lock')
    mkdirSync(lock)
    try {
      if (existsSync(target)) {
        assert.equal(readJson(join(target, 'manifest.json')).skill_id, skillId, 'existing output belongs to another skill')
        renameSync(target, backup)
      }
      let promoted = false
      try {
        renameSync(candidate, target)
        promoted = true
        if (receiptStage) renameSync(join(receiptStage, 'candidate.json'), join(runDir, 'candidate.json'))
        installed = true
      } catch (error) {
        if (promoted) renameSync(target, candidate)
        if (existsSync(backup)) renameSync(backup, target)
        throw error
      }
    } finally {
      rmdirSync(lock)
    }
    console.log(target)
  } finally {
    if (receiptStage) rmSync(receiptStage, { recursive: true, force: true })
    if (existsSync(backup) && !installed) {
      console.error('previous candidate kept at ' + backup)
    } else {
      rmSync(stage, { recursive: true, force: true })
    }
  }
}

try {
  await build()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
