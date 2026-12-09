import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { loadSeries, seriesArgs } from '../build/series.mjs'
import { registeredRequest, registeredSeriesRequest } from './registration.mjs'
import { resultFormat, seriesResultFormat } from './request.mjs'
import { coverageSignatureName, verifyMaintainerSignature } from './review-signature.mjs'
import { verifySeriesCoverage } from './series-coverage.mjs'
import { sha256, verifySource } from './sources.mjs'

function prepare() {
  const flags = seriesArgs({ ...Object.fromEntries(
    ['scope', 'part', 'package', 'task', 'sources-root', 'run-dir', 'coverage-confirmation', 'coverage-signature'].map(key => [key, { type: 'string' }])
  ), preview: { type: 'boolean' } })
  const { task: taskId, part, package: packageName } = flags
  const scope = flags.scope
  const { module, moduleRoot } = loadSeries(flags.series, scope)
  const confirmation = flags['coverage-confirmation']
  const signatureFile = flags['coverage-signature']
  assert.ok(scope === undefined || ['series', 'peripheral'].includes(scope), '--scope 只接受 series 或 peripheral')
  const seriesScope = scope === 'series'
  if (seriesScope) {
    assert.ok(confirmation, '--scope series 需要 --coverage-confirmation <确认记录>')
    assert.ok([taskId, part, packageName].every(value => value === undefined), '--scope series 不能与 --part、--package 或 --task 混用')
    assert.ok(Boolean(signatureFile) !== Boolean(flags.preview), '--scope series 需要 --coverage-signature，或者显式使用 --preview')
  } else {
    assert.ok(confirmation === undefined && signatureFile === undefined && !flags.preview, '覆盖确认和预览仅用于 --scope series')
    assert.ok(taskId && part && packageName, '需要 --part、--package 和 --task')
  }
  assert.ok(flags['sources-root'] && flags['run-dir'], '需要 --sources-root 和 --run-dir')
  const parserName = seriesScope ? module.production?.seriesParseEntry : module.production?.parseEntry
  assert.match(parserName ?? '', /^scripts\/[a-z0-9-]+\.mjs$/, '系列解析入口无效')
  const confirmationBytes = seriesScope ? readFileSync(resolve(confirmation)) : undefined
  const signature = signatureFile === undefined ? undefined : readFileSync(resolve(signatureFile))
  if (signature !== undefined) verifyMaintainerSignature(confirmationBytes, signature)
  const seriesInputs = seriesScope ? registeredSeriesRequest(module, moduleRoot, confirmationBytes) : undefined
  const { vendor, request } = seriesInputs ?? registeredRequest(module, moduleRoot, part, packageName, taskId)
  const parser = join(moduleRoot, parserName)
  assert.equal(realpathSync(parser), parser, '解析入口应位于登记的系列目录')
  const sourcesRoot = resolve(flags['sources-root'])
  const run = resolve(flags['run-dir'])
  if (seriesInputs) for (const source of request.sources) verifySource(sourcesRoot, source)
  mkdirSync(run)
  if (seriesScope) writeFileSync(join(run, 'coverage-confirmation.json'), confirmationBytes)
  if (signature !== undefined) writeFileSync(join(run, coverageSignatureName), signature)
  const requestFile = join(run, 'parse-request.json')
  const pendingResult = join(run, 'parse-result.pending.json')
  const requestBytes = Buffer.from(JSON.stringify(request, null, 2) + '\n')
  const requestDigest = sha256(requestBytes)
  writeFileSync(requestFile, requestBytes)
  const parserDigest = sha256(readFileSync(parser))
  const args = [parser, requestFile, sourcesRoot, pendingResult]
  const parsed = spawnSync(process.execPath, args, { encoding: 'utf8' })
  const receipt = {
    format: 'mcu-vendor-parse-run/1', status: 'failed', target: request.target, task: request.task,
    template: vendor.template, tools: vendor.tools, requestDigest,
    parser: {
      entry: parserName, digest: parserDigest, interpreter: process.execPath, runtimeVersion: process.version,
      args: args.slice(1), exitCode: parsed.status, signal: parsed.signal,
      stderr: parsed.error?.message ?? parsed.stderr
    }
  }
  try {
    assert.equal(parsed.status, 0, receipt.parser.stderr?.trim() || '系列解析失败')
    const resultBytes = readFileSync(pendingResult)
    const result = JSON.parse(resultBytes)
    assert.equal(result.format, seriesScope ? seriesResultFormat : resultFormat, '解析结果格式不符')
    assert.deepEqual(result.target, request.target, '解析结果目标不符')
    assert.equal(result.requestDigest, requestDigest, '解析结果 requestDigest 不符')
    const { dependencies, sourceDigests } = JSON.parse(parsed.stdout)
    const registeredDigests = Object.fromEntries(request.sources.map(source => [source.id, source.digest ?? 'sha256:' + source.sha256]))
    assert.deepEqual(sourceDigests, registeredDigests, '解析回执的资料摘要与请求不符')
    if (seriesInputs !== undefined) {
      for (const source of request.sources) verifySource(sourcesRoot, source)
      assert.ok(result.coverage, '系列解析结果缺少 coverage')
      verifySeriesCoverage({ target: request.target, baselineBytes: seriesInputs.baselineBytes, planBytes: seriesInputs.planBytes,
        sourceIds: request.sources.map(({ id }) => id), result: result.coverage })
    }
    receipt.dependencies = dependencies
    receipt.sourceDigests = sourceDigests
    receipt.resultDigest = sha256(resultBytes)
    renameSync(pendingResult, join(run, 'parse-result.json'))
    receipt.status = 'parsed'
  } catch (error) {
    receipt.error = error.message
    throw error
  } finally {
    rmSync(pendingResult, { force: true })
    const receiptFile = join(run, 'parse-run.json')
    writeFileSync(receiptFile, JSON.stringify(receipt, null, 2) + '\n')
    if (receipt.status === 'parsed') console.log(receiptFile)
  }
}

try {
  prepare()
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
