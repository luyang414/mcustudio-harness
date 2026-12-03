import { describe, expect, it } from 'vitest'
import { dedupeFamilies } from '../src/font-catalog.js'

describe('dedupeFamilies', () => {
  it('trims, drops empties and case-insensitive duplicates, then sorts', () => {
    expect(dedupeFamilies(['  Segoe UI ', 'segoe ui', '', 'Arial', 'Arial ', '  '])).toEqual(['Arial', 'Segoe UI'])
  })

  it('returns an empty array for empty input', () => {
    expect(dedupeFamilies([])).toEqual([])
  })
})
