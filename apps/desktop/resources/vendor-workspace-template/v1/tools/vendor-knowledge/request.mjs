import assert from 'node:assert/strict'
import { sha256 as hashBytes } from './sources.mjs'
import { verifySeriesCoverage } from './series-coverage.mjs'

const sha256 = /^[a-f0-9]{64}$/
const relativePath = value => typeof value === 'string'
  && !/[:\\]/.test(value)
  && value.split('/').every(part => part && part !== '.' && part !== '..')

export const requestFormat = 'mcu-vendor-parse-request/1'
export const resultFormat = 'mcu-vendor-parse-result/1'
export const seriesRequestFormat = 'mcu-vendor-series-parse-request/1'
export const seriesResultFormat = 'mcu-vendor-series-parse-result/1'

function registeredSources(vendor, module, sourceRegistry) {
  assert.equal(vendor.format, 'mcu-vendor-workspace/1', '厂商仓登记格式不符')
  assert.deepEqual(vendor.template, { id: 'vendor-knowledge', version: 1 }, '制作模板版本不符')
  assert.equal(vendor.tools?.interfaceVersion, 1, '制作工具接口版本不符')
  assert.equal(vendor.vendor, module.vendor, '系列所属厂商与厂商仓不符')
  assert.equal(sourceRegistry.format, 'mcu-vendor-sources/1', '资料登记格式不符')
  assert.deepEqual([sourceRegistry.vendor, sourceRegistry.series], [module.vendor, module.series], '资料登记目标不符')
  assert.ok(['local_only', 'distributable'].includes(sourceRegistry.distribution)
    && (sourceRegistry.distribution === 'distributable' || module.skill?.distribution === 'local_only'), '资料分发范围与知识包不符')
  const ids = module.inputs?.sourceIds
  assert.ok(Array.isArray(ids) && ids.length > 0 && new Set(ids).size === ids.length, '系列需要登记唯一的来源 ID')
  return ids.map(id => {
    const entries = sourceRegistry.sources.filter(source => source.id === id)
    assert.equal(entries.length, 1, id + ' 来源未登记或重复登记')
    const [source] = entries
    assert.ok(source.kind && source.version && relativePath(source.path), id + ' 来源缺少类型、版本或有效相对路径')
    if (source.kind === 'sdk' && source.files !== undefined) {
      assert.match(source.digest ?? '', /^sha256-tree:[a-f0-9]{64}$/, id + ' SDK 文件树缺少摘要')
      assert.ok(Array.isArray(source.files) && source.files.length && source.files.every(relativePath)
        && new Set(source.files).size === source.files.length, id + ' SDK 文件树需要唯一的相对路径')
    } else {
      assert.match(source.sha256 ?? '', sha256, id + ' 缺少文件 SHA-256')
    }
    return source
  })
}

export function createParseRequest({ vendor, module, sourceRegistry, part, packageName, task }) {
  const sources = registeredSources(vendor, module, sourceRegistry)
  assert.ok(module.parts.some(entry => entry.id === part && entry.package === packageName), part + ' / ' + packageName + ' 料号或封装未登记')
  assert.ok(task?.id && task.instance, '任务需要 id 和原厂外设实例')
  if (task.board) assert.ok(sources.some(({ id }) => id === task.board.sourceId), '板卡来源未登记在本次请求中')
  const { domain, vendor: vendorId, series } = module
  return { format: requestFormat, target: { domain, vendor: vendorId, series, part, package: packageName }, task, sources }
}

export function createSeriesParseRequest({ vendor, module, sourceRegistry, baselineBytes, planBytes, confirmationBytes }) {
  const sources = registeredSources(vendor, module, sourceRegistry)
  const { domain, vendor: vendorId, series } = module
  const target = { domain, vendor: vendorId, series }
  const coverage = verifySeriesCoverage({ target, baselineBytes, planBytes, sourceIds: sources.map(({ id }) => id) })
  assert.ok(Buffer.isBuffer(confirmationBytes), '系列请求需要维护者覆盖基准确认记录')
  const confirmation = JSON.parse(confirmationBytes)
  assert.equal(confirmation.format, 'mcu-vendor-coverage-confirmation/1', '覆盖基准确认记录格式无效')
  assert.deepEqual(confirmation.target, target, '覆盖基准确认记录目标不符')
  assert.equal(confirmation.coverageBaselineDigest, coverage.coverageBaselineDigest, '覆盖基准确认记录的基准摘要不符')
  const sourceDigests = Object.fromEntries(sources.map(({ id, digest, sha256 }) => [id, digest ?? 'sha256:' + sha256]))
  assert.deepEqual(confirmation.sourceDigests, sourceDigests, '覆盖基准确认记录的来源摘要不符')
  assert.ok(confirmation.verdict === 'confirmed' && typeof confirmation.reviewer === 'string'
    && confirmation.reviewer.trim() && typeof confirmation.reviewedAt === 'string'
    && Number.isFinite(Date.parse(confirmation.reviewedAt)), '覆盖基准确认记录缺少确认、维护者或时间')
  return { format: seriesRequestFormat, target, ...coverage, coverageConfirmationDigest: hashBytes(confirmationBytes), sources }
}
