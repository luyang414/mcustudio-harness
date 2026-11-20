import { describe, expect, it } from 'vitest'
import { validateIntelHex } from '../src/hex.ts'

const VALID = [
  ':020000040800F2',
  ':0400000000000000FC',
  ':00000001FF',
].join('\n')

describe('Intel HEX validation', () => {
  it('accepts a well-formed file with data and EOF records', () => {
    expect(validateIntelHex(VALID)).toMatchObject({ valid: true, dataBytes: 4, errors: [] })
  })

  it('rejects an empty file', () => {
    expect(validateIntelHex('')).toMatchObject({ valid: false })
  })

  it('rejects a checksum mismatch', () => {
    const broken = VALID.replace(':0400000000000000FC', ':0400000000000000FD')
    const validation = validateIntelHex(broken)
    expect(validation.valid).toBe(false)
    expect(validation.errors.join(' ')).toMatch(/checksum/u)
  })

  it('rejects a file without an EOF record', () => {
    const broken = VALID.split('\n').filter(line => !line.endsWith('01FF')).join('\n')
    expect(validateIntelHex(broken).errors.join(' ')).toMatch(/EOF/u)
  })

  it('rejects a file with no data records', () => {
    expect(validateIntelHex(':00000001FF').errors.join(' ')).toMatch(/no data/u)
  })

  it('rejects a line without the start code', () => {
    expect(validateIntelHex('garbage\n').valid).toBe(false)
  })

  it('rejects a byte count that does not match the record length', () => {
    const broken = VALID.replace(':0400000000000000FC', ':0500000000000000FC')
    expect(validateIntelHex(broken).valid).toBe(false)
  })
})
