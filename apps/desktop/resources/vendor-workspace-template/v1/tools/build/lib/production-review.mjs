import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { seriesRequestFormat } from '../../vendor-knowledge/request.mjs'
import { readCoverageConfirmation } from '../../vendor-knowledge/registration.mjs'
import { verifyMaintainerSignature } from '../../vendor-knowledge/review-signature.mjs'
import { reviewRun, verifyConfirmation } from '../../vendor-knowledge/review.mjs'
import { readSourceFile } from '../../vendor-knowledge/sources.mjs'
import { buildTools, loadSeries } from '../series.mjs'

export function verifyProductionReview({ series, module, moduleRoot, skillDir, runDir, confirmation, scope, preview, signature }) {
  if (!module.production) return
  assert.ok(runDir && confirmation, series + ' 打包需要 --review-run 和 --review-confirmation')
  const run = resolve(runDir)
  const request = JSON.parse(readSourceFile(run, 'parse-request.json'))
  const seriesScope = request.format === seriesRequestFormat
  assert.equal(seriesScope, scope === 'series', '系列候选须使用厂商仓的系列复核流程（--scope series）')
  assert.equal(Boolean(request.task?.basePackage), scope === 'peripheral', '专项候选须使用 --scope peripheral')
  const registration = scope ? loadSeries(series, scope) : { module, moduleRoot }
  const review = reviewRun(run, skillDir, registration)
  const approval = readFileSync(confirmation)
  verifyConfirmation(review, JSON.parse(approval))
  if (scope && !preview) {
    if (seriesScope) readCoverageConfirmation(run, true)
    assert.ok(signature, '正式打包需要 --review-signature')
    verifyMaintainerSignature(approval, readFileSync(signature))
  }
  if (scope && preview) {
    assert.equal(registration.module.skill.distribution, 'local_only', '预览归档仅可用于 local_only 候选')
  }
  // Verify files outside the displayed scope before including them in the archive.
  execFileSync(process.execPath, [join(buildTools, 'verify.mjs'), '--series', series, '--skill-dir', skillDir, ...(scope ? ['--scope', scope] : [])])
}
