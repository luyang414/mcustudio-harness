import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { resultFormat } from '../../../../../tools/vendor-knowledge/request.mjs'
import { sha256, verifySource } from '../../../../../tools/vendor-knowledge/sources.mjs'

const [requestPath, sourcesRoot, output] = process.argv.slice(2)
const requestBytes = readFileSync(requestPath)
const { target, task, sources } = JSON.parse(requestBytes)
const verified = new Map(sources.map(source => [source.id, verifySource(sourcesRoot, source)]))
const [header, ...rows] = verified.get('ds').bytes.toString('utf8').trimEnd().split(/\r?\n/u)
assert.equal(header, 'pad\tpin\tsignal\taf', 'unexpected sample table columns')
const pins = rows.map(row => {
  const [pad, pin, signal, rawAf] = row.split('\t')
  assert.match(pin, /^[1-9][0-9]*$/u, 'invalid sample pin number')
  assert.match(rawAf, /^[0-9]+$/u, 'invalid sample AF')
  const evidence = [{ sourceId: 'ds', page: 1, locator: 'Synthetic pin table', match: row }]
  return { pad, pin, evidence, routes: [{
    instance: task.instance, signal, requires: { [pad + '.AF']: Number(rawAf) }, evidence
  }] }
})

const relative = 'Drivers/example_hal.h'
const lines = verified.get('sdk').files.get(relative).toString('utf8').split(/\r?\n/u)
function sdkConstant(name) {
  const index = lines.findIndex(line => line.startsWith('#define ' + name + ' '))
  assert.ok(index >= 0, 'missing sample SDK definition ' + name)
  return { value: Number(lines[index].split(/\s+/u).at(-1)),
    evidence: { sourceId: 'sdk', relative, line: index + 1, match: lines[index] } }
}
const peripherals = [{ instance: task.instance, clock: sdkConstant('EXAMPLE_PCLK_HZ'), baud: sdkConstant('EXAMPLE_USART_BAUD') }]
writeFileSync(output, JSON.stringify({
  format: resultFormat, target, requestDigest: sha256(requestBytes), pins, peripherals, issues: []
}, null, 2) + '\n')
console.log(JSON.stringify({ dependencies: {}, sourceDigests: Object.fromEntries(
  [...verified].map(([id, source]) => [id, source.digest])
) }))
