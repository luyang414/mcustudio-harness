import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { reviewRun, verifyConfirmation } from '../../vendor-knowledge/review.mjs'
import { buildTools } from '../series.mjs'

export function verifyProductionReview({ series, module, moduleRoot, skillDir, runDir, confirmation }) {
  if (!module.production) return
  assert.ok(runDir && confirmation, series + ' 打包需要 --review-run 和 --review-confirmation')
  const review = reviewRun(resolve(runDir), skillDir, { module, moduleRoot })
  verifyConfirmation(review, JSON.parse(readFileSync(confirmation, 'utf8')))
  // Verify files outside the displayed scope before including them in the archive.
  execFileSync(process.execPath, [join(buildTools, 'verify.mjs'), '--series', series, '--skill-dir', skillDir])
}
