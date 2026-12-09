import { describe, expect, it } from 'vitest'
import { parseVendorIndex } from '../src/vendor-sources/index-file.ts'

describe('vendor index', () => {
  it('parses a valid vendor entry', () => {
    expect(parseVendorIndex({
      format: 'mcustudio-vendor-index/1',
      vendors: [{ vendor: 'puya', name: '普冉', repository: 'https://github.com/luyang414/chip-knowledge-puya' }],
    })).toEqual([{ vendor: 'puya', name: '普冉', repository: 'https://github.com/luyang414/chip-knowledge-puya' }])
  })

  it('rejects duplicate vendors and non-HTTPS repositories', () => {
    expect(() => parseVendorIndex({
      format: 'mcustudio-vendor-index/1',
      vendors: [
        { vendor: 'puya', name: '普冉', repository: 'https://github.com/a/b' },
        { vendor: 'puya', name: '普冉 2', repository: 'https://github.com/a/c' },
      ],
    })).toThrow(/重复/u)
    expect(() => parseVendorIndex({
      format: 'mcustudio-vendor-index/1',
      vendors: [{ vendor: 'puya', name: '普冉', repository: 'http://github.com/a/b' }],
    })).toThrow(/无效/u)
  })
})
