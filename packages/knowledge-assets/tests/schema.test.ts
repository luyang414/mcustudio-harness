import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { IssueCollector } from '../src/issues.ts'
import { validateHardwarePackage } from '../src/hardware-schema.ts'

const here = dirname(fileURLToPath(import.meta.url))
const schemaRoot = join(here, '..', 'schema')

describe('vendored 0.5 hardware Schema', () => {
  it('副本与来源清单的 SHA-256 一致', () => {
    const source = JSON.parse(readFileSync(join(schemaRoot, 'SOURCE.json'), 'utf8')) as { sha256: string }
    const actual = createHash('sha256').update(readFileSync(join(schemaRoot, 'hardware.schema.json'))).digest('hex')
    expect(actual).toBe(source.sha256)
  })

  it('缺少 SystemSection 必填数组（clock_nodes）时产生结构错误', () => {
    const issues = new IssueCollector()
    validateHardwarePackage({
      manifest: {},
      files: new Map([
        ['system/core.json', {
          scope: { scope_id: 'demo:scope', vendor: 'puya', family: 'DEMO', part_numbers: [], revisions: [] },
          scopes: [],
          devices: [],
          package_definitions: [],
          pad_bonds: [],
          pads: [],
          routes: [],
          facts: [],
          selectors: [],
          signal_groups: [],
          gpio_requirements: [],
          clock_edges: [],
          clock_gates: [],
          irqs: [],
          registers: [],
          register_fields: [],
          instances: [],
          gaps: [],
          gpio_parameters: [],
          gpio_encodings: [],
        }],
      ]),
      issues,
    })
    // Manifest itself is invalid too; the point is that the system file is checked
    // against the full Schema rather than the previous shallow shape hook.
    expect(issues.issues.some(issue => issue.path === 'system/core.json' && issue.message.includes('clock_nodes'))).toBe(true)
  })
})
