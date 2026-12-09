import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, repoRoot } from '../build/series.mjs'
import { createParseRequest, createSeriesParseRequest } from './request.mjs'
import { coverageSignatureName, verifyMaintainerSignature } from './review-signature.mjs'
import { readSourceFile } from './sources.mjs'

export function registeredRequest(module, moduleRoot, part, packageName, taskId) {
  assert.ok(typeof taskId === 'string' && /^[a-z0-9-]+$/.test(taskId)
    && module.production?.tasks?.includes(taskId), taskId + ' 未登记为系列制作任务')
  const vendor = readJson(join(repoRoot, 'vendor.json'))
  const task = readJson(join(moduleRoot, 'tasks', taskId + '.json'))
  assert.equal(task.id, taskId, '任务文件与已登记的 ID 不符')
  const request = createParseRequest({
    vendor, module, sourceRegistry: readJson(join(moduleRoot, 'sources.json')), part, packageName, task
  })
  return { vendor, request }
}

export function registeredSeriesRequest(module, moduleRoot, confirmationBytes) {
  const vendor = readJson(join(repoRoot, 'vendor.json'))
  const baselineBytes = readSourceFile(moduleRoot, 'coverage-baseline.json')
  const planBytes = readSourceFile(moduleRoot, 'coverage-plan.json')
  const request = createSeriesParseRequest({
    vendor, module, sourceRegistry: readJson(join(moduleRoot, 'sources.json')), baselineBytes, planBytes, confirmationBytes
  })
  return { vendor, request, baselineBytes, planBytes }
}

export function readCoverageConfirmation(run, requireSignature = false) {
  const bytes = readSourceFile(run, 'coverage-confirmation.json')
  if (requireSignature || existsSync(join(run, coverageSignatureName))) {
    verifyMaintainerSignature(bytes, readSourceFile(run, coverageSignatureName))
  }
  return bytes
}
