import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { verifySource } from '../../../../../tools/vendor-knowledge/sources.mjs'

const require = createRequire(import.meta.url)
const { buildSourceContents } = require('../../../../../tools/build/lib/source-contents.cjs')
const { bundleQuery } = require('../../../../../tools/query/bundle.cjs')

export function buildCandidate({ bundle, sourcesRoot, module, parseInputs }) {
  const { request, resultPath } = parseInputs
  const { products, pinouts, clock, byPart, facts } = JSON.parse(readFileSync(resultPath))
  const { skill, series } = module
  const knowledge = 'references/knowledge/'
  const sourcesDir = 'references/sources/'
  const write = (path, bytes) => {
    const file = join(bundle, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, bytes)
  }
  const json = (path, value) => write(path, JSON.stringify(value, null, 2) + '\n')
  const sourceMetadata = {}
  for (const source of request.sources) {
    const { bytes, files } = verifySource(sourcesRoot, source)
    sourceMetadata[source.id] = { original: source.path, kind: source.kind, version: source.version,
      license: skill.license, distribution: skill.distribution }
    if (files) {
      for (const [path, contents] of files) write(sourcesDir + source.path + '/' + path, contents)
    } else {
      write(sourcesDir + source.path, bytes)
      write(sourcesDir + 'chunks.jsonl', JSON.stringify({ source_id: source.id, chunk_id: 'foundation-1',
        page: 1, text: bytes.toString('utf8') }) + '\n')
    }
  }
  const profile = JSON.parse(readFileSync(new URL('../project-profile.json', import.meta.url)))
  json(sourcesDir + 'manifest.json', {
    distribution: skill.distribution, sources: sourceMetadata,
    contents: buildSourceContents({ manifest: { sources: sourceMetadata }, sourcesRoot: join(bundle, sourcesDir), series, profile }),
  })
  for (const { part, package: packageName, fields } of products) {
    const device = knowledge + 'devices/' + part + '/'
    const { pins } = pinouts.find(({ parts }) => parts.includes(part))
    json(device + 'info.json', { device: part, package: packageName, specifications: fields })
    json(device + 'pins.json', { package: packageName, pins })
    json(device + 'ips.json', byPart[part])
  }
  json(knowledge + 'manifest.json', { format: 'mcu-template-pack-sample/1', id: 'example.minimal', series,
    version: skill.version, devices: products.map(({ part }) => part), coveredIpTypes: [], codeReference: { sdkVersion: profile.sdk.version } })
  json(knowledge + 'products.json', { series, products })
  json(knowledge + 'package-pinouts.json', { pinouts })
  json(knowledge + 'clock.json', clock)
  json(knowledge + 'coverage.json', { format: 'mcu-coverage-sample/1', items: [],
    gaps: ['Synthetic fixture includes clock and pin routing. NVIC, DMA and native compilation require vendor evidence.'] })
  json(knowledge + 'evidence-map.json', { format: 'mcu-knowledge-evidence/0.1', facts })
  json(knowledge + 'project/profiles/' + series + '.json', profile)
  write('query.cjs', bundleQuery())
  write('SKILL.md', ['---', 'name: ' + skill.skill_id, 'description: Synthetic two-part foundation example.',
    'metadata:', '  keywords: [foundation]', '---', '', '# Synthetic series', '', '[Query contract](references/query-contract.md)', ''].join('\n'))
  const actions = ['info','instances','coverage','resolve','parameters','pins','pin','nvic','dma','rcc','guide','verify','peripheral_config','peripheral_fields']
  write('references/query-contract.md', '# Query contract\n\nBind the package ID, version, part and package. Actions include '
    + actions.map(action => '`' + action + '`').join(', ') + '.\n')
}
