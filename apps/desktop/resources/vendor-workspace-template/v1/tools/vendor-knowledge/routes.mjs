import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { requestFormat, resultFormat } from './request.mjs'

const scalar = value => Number.isSafeInteger(value) || (typeof value === 'string' && value.trim() !== '')
const mapEntries = (map, label) => {
  if (map === undefined) return []
  assert.ok(map && typeof map === 'object' && !Array.isArray(map), label + ' 应为字段到值的映射')
  return Object.entries(map)
}

function evidenceOf(sources, refs, label) {
  assert.ok(Array.isArray(refs) && refs.length, label + ' 缺少证据')
  for (const ref of refs) {
    assert.ok(ref && typeof ref === 'object', label + ' 证据定位无效')
    assert.ok(sources.has(ref.sourceId), label + ' 来源 ' + ref.sourceId + ' 未登记')
    if (ref.relative !== undefined) {
      const source = sources.get(ref.sourceId)
      assert.ok(source.kind === 'sdk' && typeof ref.relative === 'string' && !/[:\\]/.test(ref.relative)
        && ref.relative.split('/').every(part => part && part !== '.' && part !== '..')
        && (!source.files || source.files.includes(ref.relative))
        && Number.isSafeInteger(ref.line) && ref.line > 0, label + ' SDK 证据需要有效的相对路径和行号')
    } else {
      assert.ok(Number.isSafeInteger(ref.page) && ref.page > 0 && typeof ref.locator === 'string' && ref.locator.trim(),
        label + ' 手册证据需要 PDF 页号和原文位置')
    }
  }
  return refs
}

export function checkRoutes({ requestBytes, result, selection }) {
  const request = JSON.parse(requestBytes)
  assert.equal(request.format, requestFormat, '解析请求格式不符')
  assert.equal(result.format, resultFormat, '解析结果格式不符')
  assert.deepEqual(result.target, request.target, '解析结果目标与请求不符')
  assert.equal(result.requestDigest, createHash('sha256').update(requestBytes).digest('hex'), 'requestDigest 与实际请求字节不符')
  assert.deepEqual(result.issues, [], '解析结果仍有缺项或冲突')
  assert.ok(Array.isArray(selection) && selection.length, '需要指定待核对的引脚和信号')
  const sources = new Map(request.sources.map(source => [source.id, source]))
  assert.equal(sources.size, request.sources.length, '请求有重复来源 ID')
  assert.ok(Array.isArray(result.pins), '解析结果缺少引脚清单')
  const gpioPins = result.pins.filter(pin => pin.pad !== undefined)
  const pinsByPad = new Map(gpioPins.map(pin => [pin.pad, pin]))
  assert.equal(pinsByPad.size, gpioPins.length, '结果有重复焊盘')
  const fixedFacts = new Map(gpioPins.flatMap(pin =>
    mapEntries(pin.fixed, pin.pad).map(([field, fact]) => [pin.pad + '.' + field, fact])))

  const seenPads = new Set()
  const seenPhysicalPins = new Set()
  const seenSignals = new Set()
  const selectors = new Map()
  const instance = request.task.instance
  const pins = selection.map(({ pad, signal, requires }) => {
    const label = pad + ' / ' + signal
    const pin = pinsByPad.get(pad)
    assert.ok(typeof pin?.pin === 'string' && pin.pin.trim(), label + ' 缺少该封装的物理脚位')
    assert.ok(!seenPads.has(pad) && !seenPhysicalPins.has(pin.pin) && !seenSignals.has(signal), label + ' 引脚或信号重复')
    seenPads.add(pad)
    seenPhysicalPins.add(pin.pin)
    seenSignals.add(signal)
    const physicalEvidence = evidenceOf(sources, pin.evidence, pad + ' 封装脚位')
    assert.ok(Array.isArray(pin.routes), label + ' 缺少路由清单')
    const candidates = pin.routes.filter(route => route.instance === instance && route.signal === signal
      && (requires === undefined || isDeepStrictEqual(route.requires ?? {}, requires)))
    assert.equal(candidates.length, 1, label + ' 需要 ' + instance + ' 的唯一匹配路由')
    const [route] = candidates
    const evidence = evidenceOf(sources, route.evidence, label + ' 复用')
    const fixed = Object.fromEntries(mapEntries(route.when, label + ' when').map(([field, expected]) => {
      const fact = fixedFacts.get(field)
      assert.ok(fact && scalar(fact.value), label + ' 固定条件 ' + field + ' 缺少已知值')
      evidenceOf(sources, fact.evidence, field + ' 固定条件')
      assert.ok(scalar(expected), field + ' 固定条件须使用整数或原厂枚举')
      assert.equal(fact.value, expected, field + ' 固定条件与路由不符，实际 ' + fact.value + '，预期 ' + expected)
      return [field, fact]
    }))
    for (const [field, value] of mapEntries(route.requires, label + ' requires')) {
      assert.ok(!fixedFacts.has(field), field + ' 是固定条件，不能写入 requires')
      assert.ok(scalar(value), field + ' 选择值须为整数或原厂枚举')
      const previous = selectors.get(field)
      assert.ok(previous === undefined || previous.value === value,
        field + ' 取值冲突，' + previous?.label + ' 要求 ' + previous?.value + '，' + label + ' 要求 ' + value)
      selectors.set(field, { label, value })
    }
    return { pad, number: pin.pin, signal, physicalEvidence, evidence, fixed }
  })
  if (request.task.signals !== undefined) {
    assert.deepEqual([...seenSignals].sort(), [...request.task.signals].sort(), '选择的信号与任务要求不符')
  }
  return { pins, requires: Object.fromEntries([...selectors].map(([field, entry]) => [field, entry.value])) }
}
