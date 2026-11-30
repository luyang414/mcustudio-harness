import { expect, it } from 'vitest'
import { collectKnowledgeEvidence } from '../src/coding-knowledge.js'

it('keeps candidate and field-grouped locators and reports field-level gaps', () => {
  const manual = { source_id: 'manual', chunk_id: 'adc-clock' }
  const sdk = { source_id: 'sdk', sdk_path: 'Drivers/adc.h', line: 42 }
  const receipt = { data: { resources: {
    rcc: { data: { evidence_refs: { gate: [sdk], divider: [manual, sdk] },
      evidence_status: { gate: 'mapped', divider: 'mapped', multiplier: 'missing' } } },
    pins: [{ evidence_refs: [manual], evidence_status: 'mapped' }],
  } } }
  expect(collectKnowledgeEvidence(receipt)).toEqual({ refs: [sdk, manual], missing: true })
})
