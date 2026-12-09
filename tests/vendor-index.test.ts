import { describe, expect, it } from 'vitest'
import { parseVendorIndex } from '../scripts/lib/vendor-index.mjs'

describe('packaged vendor index', () => {
  it('accepts one valid vendor entry', () => {
    expect(parseVendorIndex({
      format: 'mcustudio-vendor-index/1',
      vendors: [{ vendor: 'puya', name: '普冉', repository: 'https://github.com/luyang414/chip-knowledge-puya' }],
    })).toHaveLength(1)
  })

  it('rejects duplicate vendors and invalid ids', () => {
    expect(() => parseVendorIndex({
      format: 'mcustudio-vendor-index/1',
      vendors: [
        { vendor: 'puya', name: '普冉', repository: 'https://github.com/a/b' },
        { vendor: 'puya', name: '普冉 2', repository: 'https://github.com/a/c' },
      ],
    })).toThrow(/重复/u)
    expect(() => parseVendorIndex({
      format: 'mcustudio-vendor-index/1',
      vendors: [{ vendor: 'Puya', name: '普冉', repository: 'https://github.com/a/b' }],
    })).toThrow(/无效/u)
  })
})
