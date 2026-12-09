import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { sha256, verifySource } from '../../../../../tools/vendor-knowledge/sources.mjs'

const [, , requestPath, sourcesRoot, resultPath] = process.argv
const bytes = readFileSync(requestPath)
const request = JSON.parse(bytes)
const inputs = request.sources.map(source => ({ ...source, ...verifySource(sourcesRoot, source) }))
const { products, pinouts, clock } = JSON.parse(inputs.find(({ id }) => id === 'foundation').bytes)
const parts = products.map(({ part, package: packageName }) => ({ id: part, package: packageName, pinoutId: packageName.toLowerCase() }))
const mapping = new Map(parts.map(({ id, pinoutId }) => [id, pinoutId]))
const add = (step, key, locator, parts) => ({ step, key, sourceId: 'foundation', locator, parts })
const items = [
  ...products.flatMap(({ part, fields }) => fields.map(({ field, value }) => add('products', field + '/' + value, 'Synthetic Table 1', [part]))),
  ...pinouts.flatMap(({ parts, pins }) => pins.flatMap(({ number, name, functions }) => {
    const prefix = mapping.get(parts[0]) + '/' + number + '/'
    return [
      add('pins', prefix + name, 'Synthetic Table 2', parts),
      ...functions.map(({ af, signal }) => add('pins', prefix + 'AF' + af + '/' + signal, 'Synthetic Table 3', parts)),
    ]
  })),
  ...clock.nodes.filter(node => node.inid).map(node =>
    add('resources', 'edge:' + node.inid + '>' + node.id, 'Synthetic Figure 1', parts.map(({ id }) => id))),
]
assert.deepEqual(parts, request.parts)
const byPart = Object.fromEntries(parts.map(({ id }) => [id, { instances: { USART1: { ipType: 'USART', rcc: { source: 'PCLK' } } } }]))
const facts = Object.fromEntries([
  ['table:products', 'Synthetic Table 1'], ['table:pins', 'Synthetic Table 2'], ['table:af', 'Synthetic Table 3'],
  ['table:clock', 'Synthetic Figure 1'],
].map(([key, locator]) => [key, [{ source_id: 'foundation', chunk_id: 'foundation-1', locator }]]))
writeFileSync(resultPath, JSON.stringify({
  format: 'mcu-vendor-series-parse-result/1', target: request.target, requestDigest: sha256(bytes),
  coverage: { parts, items }, products, pinouts, clock, byPart, facts, issues: [],
}), { flag: 'wx' })
console.log(JSON.stringify({ sourceDigests: Object.fromEntries(inputs.map(({ id, digest }) => [id, digest])) }))
