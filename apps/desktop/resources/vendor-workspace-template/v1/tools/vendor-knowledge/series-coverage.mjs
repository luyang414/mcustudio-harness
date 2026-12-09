import assert from 'node:assert/strict'
import { sha256 } from './sources.mjs'

const steps = new Set(['products', 'pins', 'resources', 'profile'])
const nonempty = value => typeof value === 'string' && value.trim().length > 0

function indexCoverage(document, sourceIds) {
  assert.ok(Array.isArray(document?.parts) && document.parts.length, '覆盖数据缺少系列料号')
  const parts = new Map()
  for (const part of document.parts) {
    assert.ok(nonempty(part?.id) && nonempty(part.package) && nonempty(part.pinoutId), '料号需要 id、package 和 pinoutId')
    assert.ok(!parts.has(part.id), '重复料号 ' + part.id)
    parts.set(part.id, part)
  }
  assert.ok(Array.isArray(document.items) && document.items.length, '覆盖数据缺少条目')
  const items = new Map()
  for (const item of document.items) {
    assert.ok(steps.has(item?.step) && nonempty(item.key), '覆盖条目需要有效步骤和稳定键')
    assert.ok(sourceIds.has(item.sourceId) && nonempty(item.locator), `${item.step} / ${item.key} 来源或定位无效：${item.sourceId}`)
    assert.ok(Array.isArray(item.parts) && item.parts.length, `${item.step} / ${item.key} 缺少适用料号`)
    for (const part of item.parts) {
      const key = JSON.stringify([item.step, item.key, part])
      assert.ok(parts.has(part) && !items.has(key), `${item.step} / ${item.key} 适用料号无效或重复：${part}`)
      items.set(key, item)
    }
  }
  return { parts, items }
}

function verifyAgainstBaseline(baseline, document, label) {
  for (const [id, expected] of baseline.parts) {
    const actual = document.parts.get(id)
    assert.ok(actual?.package === expected.package && actual?.pinoutId === expected.pinoutId,
      `${label}的料号封装映射缺失或不符：${id} / ${expected.package} / ${expected.pinoutId}`)
  }
  assert.equal(document.parts.size, baseline.parts.size, label + '含基准以外的料号')
  for (const [key, expected] of baseline.items) {
    const actual = document.items.get(key)
    const [step, itemKey, part] = JSON.parse(key)
    assert.ok(actual?.sourceId === expected.sourceId && actual?.locator === expected.locator,
      `${label}的覆盖条目缺失或出处不符：${step} / ${itemKey} / ${part}（${expected.sourceId}，${expected.locator}）`)
  }
}

/** Compare plan and results with the vendor repository's independently reviewed baseline. */
export function verifySeriesCoverage({ target, baselineBytes, planBytes, sourceIds, result }) {
  const baseline = JSON.parse(baselineBytes)
  const plan = JSON.parse(planBytes)
  assert.equal(baseline?.format, 'mcu-vendor-coverage-baseline/1', '覆盖基准格式无效')
  assert.equal(plan?.format, 'mcu-vendor-coverage-plan/1', '覆盖计划格式无效')
  assert.deepEqual(baseline.target, target, '覆盖基准目标不符')
  assert.deepEqual(plan.target, target, '覆盖计划目标不符')
  const coverageBaselineDigest = sha256(baselineBytes)
  assert.equal(plan.coverageBaselineDigest, coverageBaselineDigest, '覆盖计划的 coverageBaselineDigest 不符')
  const registered = new Set(sourceIds)
  const expected = indexCoverage(baseline, registered)
  const planned = indexCoverage(plan, registered)
  verifyAgainstBaseline(expected, planned, '计划')
  assert.equal(planned.items.size, expected.items.size, '计划含基准以外的覆盖条目')
  if (result !== undefined) verifyAgainstBaseline(expected, indexCoverage(result, registered), '解析结果')
  return { parts: baseline.parts, coverageBaselineDigest, coveragePlanDigest: sha256(planBytes) }
}
