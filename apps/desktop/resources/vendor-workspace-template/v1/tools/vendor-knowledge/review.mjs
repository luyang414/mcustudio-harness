import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { fileURLToPath } from 'node:url'
import { contentFingerprint } from '../build/lib/studio-assets.mjs'
import { registeredRequest } from './registration.mjs'
import { readSourceFile, sha256 } from './sources.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '..', '..')

export function createReview({ request, result, candidate, requestDigest, resultDigest, data, diagnostics = [] }) {
  const { target, task } = request
  const issues = [...result.issues.map(issue => typeof issue === 'string' ? issue : issue.message ?? JSON.stringify(issue)), ...diagnostics]
  const sources = request.sources.map(({ id, kind, version, sha256, digest }) => ({
    id, kind, version, digest: digest ?? 'sha256:' + sha256
  }))
  const chunks = new Map((data?.chunks ?? []).map(chunk => [chunk.chunk_id, chunk]))
  const refs = key => (data?.evidence?.facts?.[key] ?? []).map(ref => ({
    sourceId: ref.source_id, page: chunks.get(ref.chunk_id)?.page, path: ref.sdk_path,
    line: ref.line, locator: ref.locator ?? ref.section_slug ?? ref.chunk_id, match: ref.match ?? ref.quote, boxes: ref.boxes
  }))
  const projectPin = ({ name, pad, number, kind, additional, note, evidenceKey, functions }) => ({
    name, pad, number, kind, additional, note, evidence: refs(evidenceKey),
    routes: functions.map(({ instance, signal, af, value, evidenceKey }) => ({
      instance, signal, af, value, evidence: refs(evidenceKey),
    })),
  })
  const inventory = data?.products && {
    products: data.products.products.map(({ part, package: packageName, evidenceKey, fields }) => ({
      part, package: packageName, evidence: refs(evidenceKey),
      fields: fields.map(({ field, value, evidenceKey }) => ({ field, value, evidence: refs(evidenceKey) })),
    })),
    pins: data.pins.pins.map(projectPin),
    notes: data.pins.notes ?? [],
    pinouts: data.pinouts?.map(({ package: packageName, parts, pins }) => ({
      package: packageName, parts, pins: pins.map(projectPin),
    })),
  }
  const expected = task.signals ?? result.pins.flatMap(pin =>
    pin.routes.filter(route => route.instance === task.instance).map(route => route.signal))
  const pins = (data?.pins?.pins ?? []).flatMap(pin => pin.functions
    .filter(fn => expected.includes(fn.signal))
    .map(fn => ({
      pad: pin.pad, number: pin.number, signal: fn.signal, af: fn.af, value: fn.value,
      pinEvidence: refs(pin.evidenceKey ?? 'pin:' + pin.pad),
      routeEvidence: refs(fn.evidenceKey ?? 'pins:' + task.instance + ':' + fn.signal.slice(task.instance.length + 1) + ':' + pin.pad + ':' + fn.af)
    })))
  const clock = data?.clock
  const rcc = data?.ips?.instances?.[task.instance]?.rcc
  const byNode = new Map((clock?.nodes ?? []).map(node => [node.id, node]))
  const path = (clock?.consumerPaths?.[task.instance] ?? []).map(id => {
    const node = byNode.get(id)
    assert.ok(node, '时钟路径缺少节点 ' + id)
    return { ...node }
  })
  if (candidate) {
    if (inventory) {
      for (const product of inventory.products) {
        if (!product.evidence.length || product.fields.some(field => !field.evidence.length)) issues.push(product.part + ' 缺少规格表证据')
      }
      for (const pin of inventory.pins) {
        if (!pin.evidence.length || pin.routes.some(route => !route.evidence.length)) issues.push(pin.number + ' 脚缺少脚号或复用依据')
      }
      for (const pinout of inventory.pinouts ?? []) {
        for (const pin of pinout.pins) {
          if (!pin.evidence.length || pin.routes.some(route => !route.evidence.length)) {
            issues.push(pinout.parts.join(' / ') + ' · ' + pin.number + ' 脚缺少脚号或复用依据')
          }
        }
      }
    }
    for (const signal of new Set(expected)) {
      if (!pins.some(pin => pin.signal === signal)) issues.push('转换后的引脚表缺少 ' + signal)
    }
    if (!pins.length && !expected.length) issues.push('转换后的引脚表没有本任务的信号')
    for (const pin of pins) {
      if (!pin.pinEvidence.length || !pin.routeEvidence.length) issues.push(pin.pad + ' / ' + pin.signal + ' 缺少脚号或复用依据')
    }
    if (!path.length) issues.push(task.instance + ' 缺少时钟路径')
  }
  const payload = {
    target, task, sources, requestDigest, resultDigest, candidate,
    pins, inventory, clock: {
      path, source: rcc?.source,
      enable: rcc?.enableRegister && rcc.enableBit ? rcc.enableRegister + '.' + rcc.enableBit : undefined,
      halEnable: rcc?.halEnable, sourceEvidence: refs('rcc:' + task.instance + ':source'),
      enableEvidence: refs('rcc:' + task.instance + ':gate'),
      gpioEvidence: [...new Set(pins.map(pin => pin.pad.slice(0, 2)))].flatMap(pad => refs('rcc:GPIO' + pad[1] + ':gate'))
    },
    sdk: { initialization: refs('sdk:' + task.instance + ':init'), parameters: refs('sdk:' + task.instance + ':parameters') },
    issues
  }
  return { format: 'mcu-vendor-review/1', payload, reviewDigest: sha256(JSON.stringify(payload)) }
}

export function verifyConfirmation(review, record) {
  assert.equal(record?.format, 'mcu-vendor-review-confirmation/1', '复核记录格式不符')
  assert.equal(record.reviewDigest, review.reviewDigest, '复核批次已变化，请重新复核当前候选数据')
  assert.ok(review.payload.candidate && review.payload.issues.length === 0, '复核批次有待处理项')
  const { target: { series, part, package: packageName }, task: { id, instance } } = review.payload
  const sections = review.payload.inventory ? ['products', 'package-pins', 'peripheral'] : undefined
  const scope = { series, part, package: packageName, taskId: id, instance, ...(sections && { sections }) }
  assert.deepEqual(record.scope, scope, '复核范围不符')
  assert.equal(record.verdict, 'confirmed', '复核记录未确认')
  assert.ok(typeof record.reviewer === 'string' && record.reviewer.trim()
    && typeof record.note === 'string' && record.note.trim()
    && typeof record.reviewedAt === 'string' && Number.isFinite(Date.parse(record.reviewedAt)), '复核记录缺少维护者、时间或确认依据')
}

function openCandidate(runDir, selectedDir, request, requestDigest, resultDigest, result) {
  const receipt = JSON.parse(readSourceFile(runDir, 'candidate.json'))
  assert.equal(receipt.format, 'mcu-vendor-candidate/1', '候选包回执格式不符')
  assert.deepEqual(receipt.target, request.target, '候选包目标不符')
  assert.deepEqual(receipt.task, request.task, '候选包任务不符')
  assert.equal(receipt.requestDigest, requestDigest, '候选包请求摘要不符')
  assert.equal(receipt.resultDigest, resultDigest, '候选包解析结果已变化')
  assert.match(receipt.skillId, /^[a-z0-9-]+$/u, '候选包 ID 无效')
  assert.match(request.target.part, /^[A-Za-z0-9_-]+$/u, '料号无效')
  const root = resolve(selectedDir ?? join(runDir, 'candidate', receipt.skillId))
  const { content_fingerprint: recorded, ...manifest } = JSON.parse(readSourceFile(root, 'manifest.json'))
  assert.equal(recorded, contentFingerprint(manifest), '候选包清单指纹不符')
  assert.equal(recorded, receipt.contentFingerprint, '候选包回执指纹不符')
  assert.equal(manifest.skill_id, receipt.skillId, '候选包 ID 不符')
  assert.equal(manifest.version, receipt.version, '候选包版本不符')
  assert.equal(manifest.target.series, request.target.series, '候选包系列不符')
  assert.ok(manifest.target.parts.includes(request.target.part), '候选包料号不匹配')
  const { package: packageName, part } = request.target
  const declared = new Map(manifest.files.map(file => [file.path, file]))
  const read = path => {
    const bytes = readSourceFile(root, path)
    assert.equal(sha256(bytes), declared.get(path)?.sha256, '候选数据摘要不符 ' + path)
    return bytes.toString('utf8')
  }
  const dataFile = path => JSON.parse(read('references/knowledge/' + path))
  const pins = dataFile('devices/' + part + '/pins.json')
  assert.equal(pins.package, packageName, '转换后引脚表封装不符')
  const pinouts = result.pinouts === undefined ? undefined : dataFile('package-pinouts.json').pinouts
  if (result.pinouts !== undefined) {
    const identity = ({ package: packageName, parts, pins }) => [packageName, parts, pins.length]
    assert.deepEqual(pinouts?.map(identity), result.pinouts.map(identity), '候选包的料号、封装或脚位数量与解析结果不符')
  }
  const data = {
    pins, ips: dataFile('devices/' + part + '/ips.json'), clock: dataFile('clock.json'),
    products: result.products === undefined ? undefined : dataFile('products.json'),
    pinouts,
    evidence: dataFile('evidence-map.json'),
    chunks: read('references/sources/chunks.jsonl').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line))
  }
  return { candidate: { skillId: receipt.skillId, version: receipt.version, contentFingerprint: recorded }, data }
}

export function reviewRun(runDir, skillDir, registration) {
  const requestBytes = readSourceFile(runDir, 'parse-request.json')
  const resultBytes = readSourceFile(runDir, 'parse-result.json')
  const request = JSON.parse(requestBytes)
  const result = JSON.parse(resultBytes)
  const requestDigest = sha256(requestBytes)
  const resultDigest = sha256(resultBytes)
  assert.equal(request.format, 'mcu-vendor-parse-request/1', '解析请求格式不符')
  assert.equal(result.format, 'mcu-vendor-parse-result/1', '解析结果格式不符')
  assert.deepEqual(result.target, request.target, '解析结果目标不符')
  assert.equal(result.requestDigest, requestDigest, '解析请求摘要不符')
  assert.ok(Array.isArray(result.issues), '解析结果缺少 issues')
  if (registration) {
    const { module, moduleRoot } = registration
    const current = registeredRequest(module, moduleRoot, request.target.part, request.target.package, request.task.id)
    assert.deepEqual(request, current.request, '复核请求与当前任务或资料登记不一致')
  }
  let candidateData = { candidate: null }
  const diagnostics = []
  if (result.issues.length === 0) {
    try {
      candidateData = openCandidate(runDir, skillDir, request, requestDigest, resultDigest, result)
    } catch (error) {
      diagnostics.push(error.code === 'ENOENT' ? '转换未完成或候选文件缺失' : error.message)
    }
  }
  return createReview({ request, result, requestDigest, resultDigest, diagnostics, ...candidateData })
}

function stageReview(viewerDir, port, reviewDigest, contents) {
  assert.match(port, /^[1-9][0-9]{0,4}$/u, '--viewer-port 无效')
  assert.ok(Number(port) <= 65535, '--viewer-port 无效')
  const root = resolve(viewerDir)
  assert.ok(existsSync(join(root, 'index.html')), '--viewer-dir 应包含复核页 index.html')
  const folder = join(root, 'candidate-reviews')
  mkdirSync(folder, { recursive: true })
  const pending = join(folder, '.' + randomUUID() + '.tmp')
  try {
    writeFileSync(pending, contents, { flag: 'wx' })
    renameSync(pending, join(folder, reviewDigest + '.json'))
  } finally {
    rmSync(pending, { force: true })
  }
  return 'http://127.0.0.1:' + port + '/#candidate-review?batch=' + reviewDigest
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: {
      'run-dir': { type: 'string' }, 'skill-dir': { type: 'string' }, confirmation: { type: 'string' },
      'viewer-dir': { type: 'string' }, 'viewer-port': { type: 'string', default: '5173' },
    } })
    assert.ok(values['run-dir'], '需要 --run-dir')
    const runDir = resolve(values['run-dir'])
    const viewerDir = resolve(values['viewer-dir'] ?? join(repoRoot, 'viewer'))
    const review = reviewRun(runDir, values['skill-dir'])
    if (values.confirmation) {
      verifyConfirmation(review, JSON.parse(readFileSync(values.confirmation, 'utf8')))
      console.log(review.reviewDigest)
    } else {
      const report = join(runDir, 'review.json')
      const contents = JSON.stringify(review, null, 2) + '\n'
      writeFileSync(report, contents)
      console.log(report)
      console.log(`复核页服务: node tools/vendor-knowledge/serve-review.mjs --port ${values['viewer-port']}`)
      console.log(stageReview(viewerDir, values['viewer-port'], review.reviewDigest, contents))
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
