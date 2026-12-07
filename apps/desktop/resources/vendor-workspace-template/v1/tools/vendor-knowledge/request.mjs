import assert from 'node:assert/strict'

const sha256 = /^[a-f0-9]{64}$/
const relativePath = value => typeof value === 'string'
  && !/[:\\]/.test(value)
  && value.split('/').every(part => part && part !== '.' && part !== '..')

export const requestFormat = 'mcu-vendor-parse-request/1'
export const resultFormat = 'mcu-vendor-parse-result/1'

export function createParseRequest({ vendor, module, sourceRegistry, part, packageName, task }) {
  assert.equal(vendor.format, 'mcu-vendor-workspace/1', '厂商仓登记格式不符')
  assert.deepEqual(vendor.template, { id: 'vendor-knowledge', version: 1 }, '制作模板版本不符')
  assert.equal(vendor.tools?.interfaceVersion, 1, '制作工具接口版本不符')
  assert.equal(vendor.vendor, module.vendor, '系列所属厂商与厂商仓不符')
  assert.equal(sourceRegistry.format, 'mcu-vendor-sources/1', '资料登记格式不符')
  assert.deepEqual([sourceRegistry.vendor, sourceRegistry.series], [module.vendor, module.series], '资料登记目标不符')
  assert.ok(['local_only', 'distributable'].includes(sourceRegistry.distribution)
    && (sourceRegistry.distribution === 'distributable' || module.skill?.distribution === 'local_only'), '资料分发范围与知识包不符')
  assert.ok(module.parts.some(entry => entry.id === part && entry.package === packageName), part + ' / ' + packageName + ' 料号或封装未登记')
  assert.ok(task?.id && task.instance, '任务需要 id 和原厂外设实例')

  const ids = module.inputs?.sourceIds
  assert.ok(Array.isArray(ids) && ids.length > 0 && new Set(ids).size === ids.length, '系列需要登记唯一的来源 ID')
  const sources = ids.map(id => {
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
  if (task.board) assert.ok(sources.some(({ id }) => id === task.board.sourceId), '板卡来源未登记在本次请求中')
  const { domain, vendor: vendorId, series } = module
  return { format: requestFormat, target: { domain, vendor: vendorId, series, part, package: packageName }, task, sources }
}
