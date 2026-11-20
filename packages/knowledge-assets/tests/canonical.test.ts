import { describe, expect, it } from 'vitest'
import { canonicalJson, contentDigest, KnowledgeAssetError, parseStrictJsonBytes, parseStrictJsonText, sha256Hex } from '../src/index.ts'

/**
 * The candidate byte baseline is the prototype Python implementation
 * (`json.dumps(..., ensure_ascii=False, sort_keys=True, indent=2) + "\n"`).
 * These goldens were produced with CPython 3 from that exact expression.
 */
const PYTHON_GOLDEN = [
  '{',
  '  "a": [',
  '    true,',
  '    null,',
  '    "é😀",',
  '    "\\u0001\\t"',
  '  ],',
  '  "nested": {',
  '    "empty": {},',
  '    "k": []',
  '  },',
  '  "z": 1,',
  '  "\uE000": "bmp",',
  '  "\u{10000}": "astral"',
  '}',
].join('\n')

const PYTHON_GOLDEN_DIGEST = 'sha256:d05c2917ef98d9bf2245881ce1ff4e64ce09181939d51388d4e80f0b88758dce'

const SECOND_GOLDEN_DIGEST = 'sha256:3fbcb117dec4d5dab2f86eca900bf2dbbf0b6524911c0438cbba322f559d338c'

describe('canonical JSON matches the Python prototype bytes', () => {
  it('sorts keys by code point and escapes only what Python escapes', () => {
    const sample = {
      z: 1,
      a: [true, null, 'é😀', '\u0001\t'],
      '\uE000': 'bmp',
      '\u{10000}': 'astral',
      nested: { k: [], empty: {} },
    }
    expect(canonicalJson(sample)).toBe(PYTHON_GOLDEN)
    expect(contentDigest(sample)).toBe(PYTHON_GOLDEN_DIGEST)
  })

  it('digests nested manifests identically, including a trailing newline', () => {
    const document = {
      format_version: 'mcu-kb/0.3',
      files: [{ bytes: 10, path: 'NOTICE.md', sha256: 'a'.repeat(64) }],
      nested: { b: [1, 2], a: 'x' },
    }
    expect(contentDigest(document)).toBe(SECOND_GOLDEN_DIGEST)
  })

  it('prints non-integral floats like Python repr', () => {
    const values = [1.5, 0.1, 1e-7, 1e-5, 1234.5, 1.2345678901234567]
    expect(values.map(value => canonicalJson([value]))).toEqual([
      '[\n  1.5\n]',
      '[\n  0.1\n]',
      '[\n  1e-07\n]',
      '[\n  1e-05\n]',
      '[\n  1234.5\n]',
      '[\n  1.2345678901234567\n]',
    ])
  })

  it('keeps DEL, U+2028 and non-ASCII literal while escaping C0 controls', () => {
    expect(canonicalJson('a\u0001b\u000fb\tc\\d"e\u007f\u2028/é')).toBe('"a\\u0001b\\u000fb\\tc\\\\d\\"e\u007f\u2028/é"')
  })

  it('refuses values Python cannot reproduce (non-finite, unsafe integers, lone surrogates)', () => {
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow(KnowledgeAssetError)
    expect(() => canonicalJson(Number.NaN)).toThrow(/finite/u)
    expect(() => canonicalJson(Number.MAX_SAFE_INTEGER + 2)).toThrow(/safe integer/u)
    expect(() => canonicalJson('\ud800')).toThrow(/surrogate/u)
  })
})

describe('strict JSON parser', () => {
  it('rejects duplicate object keys instead of keeping the last one', () => {
    expect(() => parseStrictJsonText('{"a":1,"a":2}', 'fixture.json')).toThrow(expect.objectContaining({ code: 'duplicate_key' }))
  })

  it('rejects NaN, Infinity and non-finite overflow', () => {
    for (const text of ['{"a": NaN}', '{"a": Infinity}', '{"a": -Infinity}', '{"a": 1e999}']) {
      expect(() => parseStrictJsonText(text, 'fixture.json')).toThrow(expect.objectContaining({ code: 'non_finite_number' }))
    }
  })

  it('rejects unsafe integers, lone surrogates and invalid UTF-8', () => {
    expect(() => parseStrictJsonText('{"a": 9007199254740992}', 'fixture.json')).toThrow(expect.objectContaining({ code: 'unsafe_integer' }))
    expect(() => parseStrictJsonText('{"a":"\\ud800"}', 'fixture.json')).toThrow(expect.objectContaining({ code: 'invalid_surrogate' }))
    expect(() => parseStrictJsonBytes(Buffer.from([0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d]), 'fixture.json'))
      .toThrow(expect.objectContaining({ code: 'invalid_encoding' }))
  })

  it('rejects a BOM, trailing data and excessive nesting', () => {
    expect(() => parseStrictJsonBytes(Buffer.from('\uFEFF{}', 'utf8'), 'fixture.json')).toThrow(expect.objectContaining({ code: 'bom_not_allowed' }))
    expect(() => parseStrictJsonText('{} {}', 'fixture.json')).toThrow(expect.objectContaining({ code: 'invalid_json' }))
    const deep = `${'['.repeat(80)}${']'.repeat(80)}`
    expect(() => parseStrictJsonText(deep, 'fixture.json')).toThrow(expect.objectContaining({ code: 'nesting_too_deep' }))
  })

  it('reports float literals so a caller can refuse an unportable fingerprint', () => {
    const document = parseStrictJsonText('{"files":[{"bytes":8.0}],"note":"8"}', 'manifest.json')
    expect(document.floatLexemes).toEqual([['files', 0, 'bytes']])
  })

  it('keeps __proto__ as plain data', () => {
    const value = parseStrictJsonText('{"__proto__":{"polluted":true}}', 'fixture.json').value as Record<string, unknown>
    expect(Object.getPrototypeOf(value)).toBeNull()
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined()
  })

  it('hashes exact bytes, so line endings change a file digest', () => {
    expect(sha256Hex(Buffer.from('{}\n'))).not.toBe(sha256Hex(Buffer.from('{}\r\n')))
  })
})
