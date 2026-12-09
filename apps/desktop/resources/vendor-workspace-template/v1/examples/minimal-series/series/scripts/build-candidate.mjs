import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { checkRoutes } from '../../../../../tools/vendor-knowledge/routes.mjs'
import { verifySource } from '../../../../../tools/vendor-knowledge/sources.mjs'

const require = createRequire(import.meta.url)
const { buildSourceContents } = require('../../../../../tools/build/lib/source-contents.cjs')
const { bundleQuery } = require('../../../../../tools/query/bundle.cjs')

function write(root, path, bytes) {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, bytes)
}
const json = (root, path, value) => write(root, path, JSON.stringify(value, null, 2) + '\n')

export function buildCandidate({ bundle, sourcesRoot, module, parseInputs }) {
  assert.ok(parseInputs, 'run the sample parser before building')
  const { request, requestPath, resultPath } = parseInputs
  const result = JSON.parse(readFileSync(resultPath, 'utf8'))
  const selection = result.pins.flatMap(pin => pin.routes.map(route => ({ pad: pin.pad, signal: route.signal })))
  const { pins, requires } = checkRoutes({ requestBytes: readFileSync(requestPath), result, selection })
  const { part, package: packageName } = request.target
  const [{ instance, clock, baud }] = result.peripherals
  assert.equal(instance, request.task.instance)
  assert.ok(Number.isSafeInteger(baud.value) && baud.value > 0, 'invalid example SDK baud rate')

  const knowledge = join(bundle, 'references/knowledge')
  const sourcesDir = join(bundle, 'references/sources')
  const profile = JSON.parse(readFileSync(new URL('../project-profile.json', import.meta.url), 'utf8'))
  const { series, skill } = module
  const { license, distribution } = skill
  const sources = {}
  const chunks = []
  for (const source of request.sources) {
    const { bytes, files } = verifySource(sourcesRoot, source)
    sources[source.id] = { original: source.path, kind: source.kind, version: source.version, license, distribution }
    if (files) {
      for (const [path, contents] of files) write(sourcesDir, join(source.path, path), contents)
    } else {
      write(sourcesDir, source.path, bytes)
      chunks.push({ source_id: source.id, chunk_id: source.id + '-1', page: 1, text: bytes.toString('utf8') })
    }
  }
  write(sourcesDir, 'chunks.jsonl', chunks.map(chunk => JSON.stringify(chunk)).join('\n') + '\n')
  json(sourcesDir, 'manifest.json', {
    distribution, sources, contents: buildSourceContents({ manifest: { sources }, sourcesRoot: sourcesDir, series, profile })
  })

  const facts = {}
  const addEvidence = (key, refs) => {
    facts[key] = refs.map(ref => ref.relative
      ? { source_id: ref.sourceId, sdk_path: 'ExampleSDK-1.0.0/' + ref.relative, line: ref.line, match: ref.match }
      : { source_id: ref.sourceId, chunk_id: ref.sourceId + '-' + ref.page, locator: ref.locator, match: ref.match })
    return key
  }
  const device = 'devices/' + part
  json(knowledge, 'manifest.json', {
    format: 'mcu-template-pack-sample/1', id: module.vendor + '.' + module.subject,
    series, version: skill.version, devices: [part], coveredIpTypes: ['USART'],
    ipGuides: { USART: 'ips/USART/guide.md' }, codeReference: { sdkVersion: profile.sdk.version }
  })
  json(knowledge, device + '/info.json', { device: part, package: packageName })
  json(knowledge, device + '/pins.json', {
    package: packageName, pins: pins.map(({ pad, number, signal, evidence, physicalEvidence }) => ({
      pad, number: Number(number), evidenceKey: addEvidence('pin:' + pad, physicalEvidence),
      functions: [{ instance, signal, af: requires[pad + '.AF'], evidenceKey: addEvidence('pin:' + pad + ':' + signal, evidence) }]
    }))
  })
  json(knowledge, device + '/ips.json', { instances: { [instance]: { ipType: 'USART', profile: 'sample', rcc: { source: 'PCLK' } } } })
  json(knowledge, 'clock.json', {
    format: 'mcu-clock-tree/1',
    nodes: [
      { id: 'PCLK_SRC', kind: 'source', label: 'Example PCLK', fixedHz: Number(clock.value) },
      { id: instance + '_CLK', kind: 'output', label: instance, inid: 'PCLK_SRC' },
    ],
    consumerPaths: { [instance]: ['PCLK_SRC', instance + '_CLK'] }
  })
  json(knowledge, 'ips/USART/parameters.json', {
    ipType: 'USART',
    profiles: { sample: { parameters: { baudRate: { type: 'integer', unit: 'bit/s', referenceValue: baud.value } } } }
  })
  write(knowledge, 'ips/USART/guide.md', '# Synthetic USART example\n\nConsult the source table for the TX pad and AF.\n')
  addEvidence('rcc:' + instance + ':source', [clock.evidence])
  addEvidence('sdk:' + instance + ':parameters', [baud.evidence])
  json(knowledge, 'evidence-map.json', { format: 'mcu-knowledge-evidence/0.1', facts })
  json(knowledge, 'project/profiles/' + series + '.json', profile)

  write(bundle, 'query.cjs', bundleQuery())
  write(bundle, 'SKILL.md', [
    '---', 'name: ' + skill.skill_id, 'description: Synthetic example for learning the MCU vendor workflow.',
    'metadata:', '  keywords: [usart]', '---', '', '# Synthetic MCU example', ''
  ].join('\n'))
  write(bundle, 'references/query-contract.md', [
    '# Query contract', '', 'Use the example package ID, version, device and package to bind a query.',
    'The shared runtime accepts `info`, `instances`, `coverage`, `resolve`, `parameters`, `pins`, `pin`,',
    '`nvic`, `dma`, `rcc`, `guide`, `verify`, `peripheral_config` and `peripheral_fields`.',
    'This package covers one synthetic TX route. Other actions depend on the presence of matching data.', ''
  ].join('\n'))
}
