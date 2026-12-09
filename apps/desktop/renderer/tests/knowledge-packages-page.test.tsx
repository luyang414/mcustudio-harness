import { describe, expect, it } from 'vitest'
import { missingKnowledgePackagePart } from '../src/mcu/KnowledgePackagesPage'

describe('knowledge package link', () => {
  it('links only a valid part carried by a project tool result', () => {
    expect(missingKnowledgePackagePart({ projectPackagePart: 'PY32F072R1BT7-E' })).toBe('PY32F072R1BT7-E')
    expect(missingKnowledgePackagePart({ projectPackagePart: '../outside' })).toBeUndefined()
  })
})
