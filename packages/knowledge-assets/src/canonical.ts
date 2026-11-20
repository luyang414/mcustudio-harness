import { createHash } from 'node:crypto'
import { fail } from './errors.js'

/**
 * Canonical JSON used for content fingerprints and the managed index.
 *
 * The candidate byte baseline is the prototype Python implementation
 * (`json.dumps(..., ensure_ascii=False, sort_keys=True, indent=2) + "\n"`).
 * Consequences that this module keeps on purpose:
 *
 * - object keys sort by Unicode code point, not UTF-16 code unit (surrogate
 *   pairs must therefore compare above U+E000);
 * - only `"` `\` and C0 control characters are escaped; `/`, DEL, U+2028 and
 *   non-ASCII text stay literal;
 * - numbers are printed like Python `repr`: integers without a fractional part,
 *   other values in shortest scientific/fixed form;
 * - a trailing newline is part of the digested bytes.
 *
 * JSON numbers are parsed as IEEE-754 doubles. Integral values must be safe
 * integers, and a float literal (`8.0`, `1e3`) is reported through
 * `StrictJsonDocument.floatLexemes` so callers can refuse an unportable byte
 * baseline instead of silently producing a different fingerprint.
 */
export type JsonScalar = null | boolean | number | string
export type JsonValue = JsonScalar | readonly JsonValue[] | { readonly [key: string]: JsonValue }

export interface StrictJsonDocument {
  readonly value: JsonValue
  /** JSON paths (property/index segments) whose literal was not an integer. */
  readonly floatLexemes: readonly (readonly (string | number)[])[]
}

const UTF8 = new TextDecoder('utf-8', { fatal: true })
const MAX_DEPTH = 64
const MAX_CANONICAL_DEPTH = 256

const SHORT_ESCAPES: Readonly<Record<number, string>> = {
  0x08: '\\b',
  0x09: '\\t',
  0x0a: '\\n',
  0x0c: '\\f',
  0x0d: '\\r',
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Decode UTF-8 text for a package file; BOM, NUL and invalid sequences are rejected. */
export function decodePackageText(bytes: Uint8Array, source: string): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    fail('bom_not_allowed', `${source} starts with a UTF-8 BOM`, { path: source })
  }
  let text: string
  try {
    text = UTF8.decode(bytes)
  } catch {
    fail('invalid_encoding', `${source} is not valid UTF-8`, { path: source })
  }
  if (text.includes('\u0000')) fail('binary_content', `${source} contains a NUL byte`, { path: source })
  return text
}

export function parseStrictJsonBytes(bytes: Uint8Array, source: string): StrictJsonDocument {
  return parseStrictJsonText(decodePackageText(bytes, source), source)
}

export function parseStrictJsonText(text: string, source: string): StrictJsonDocument {
  const parser = new StrictJsonParser(text, source)
  return parser.parseDocument()
}

class StrictJsonParser {
  private index = 0
  private readonly path: (string | number)[] = []
  private readonly floatLexemes: (string | number)[][] = []

  constructor(private readonly text: string, private readonly source: string) {}

  parseDocument(): StrictJsonDocument {
    this.skipWhitespace()
    const value = this.parseValue(0)
    this.skipWhitespace()
    if (this.index !== this.text.length) this.fail('invalid_json', 'trailing data after the JSON value')
    return { value, floatLexemes: this.floatLexemes }
  }

  private fail(code: Parameters<typeof fail>[0], message: string): never {
    fail(code, `${this.source}: ${message}`, { path: this.source, context: { offset: this.index } })
  }

  private skipWhitespace(): void {
    const text = this.text
    while (this.index < text.length) {
      const code = text.charCodeAt(this.index)
      // JSON whitespace only: space, tab, LF, CR.
      if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return
      this.index++
    }
  }

  private expect(character: string): void {
    if (this.text[this.index] !== character) this.fail('invalid_json', `expected ${JSON.stringify(character)}`)
    this.index++
  }

  private parseValue(depth: number): JsonValue {
    if (depth > MAX_DEPTH) this.fail('nesting_too_deep', `nesting exceeds ${MAX_DEPTH}`)
    const char = this.text[this.index]
    if (char === undefined) this.fail('invalid_json', 'unexpected end of input')
    if (char === '{') return this.parseObject(depth)
    if (char === '[') return this.parseArray(depth)
    if (char === '"') return this.parseString()
    if (char === 't') return this.parseLiteral('true', true)
    if (char === 'f') return this.parseLiteral('false', false)
    if (char === 'n') return this.parseLiteral('null', null)
    if (char === 'N' || char === 'I' || char === '+' || (char === '-' && this.text[this.index + 1] === 'I')) {
      this.fail('non_finite_number', 'NaN and Infinity are not valid JSON numbers')
    }
    if (char === '-' || (char >= '0' && char <= '9')) return this.parseNumber()
    this.fail('invalid_json', `unexpected character ${JSON.stringify(char)}`)
  }

  private parseLiteral(literal: string, value: JsonValue): JsonValue {
    if (!this.text.startsWith(literal, this.index)) this.fail('invalid_json', `invalid literal`)
    this.index += literal.length
    return value
  }

  private parseObject(depth: number): JsonValue {
    this.expect('{')
    // Null prototype keeps `__proto__` a plain data key instead of a prototype write.
    const result: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>
    this.skipWhitespace()
    if (this.text[this.index] === '}') {
      this.index++
      return result
    }
    for (;;) {
      this.skipWhitespace()
      if (this.text[this.index] !== '"') this.fail('invalid_json', 'expected an object key')
      const key = this.parseString()
      if (Object.hasOwn(result, key)) this.fail('duplicate_key', `duplicate object key ${JSON.stringify(key)}`)
      this.skipWhitespace()
      this.expect(':')
      this.skipWhitespace()
      this.path.push(key)
      result[key] = this.parseValue(depth + 1)
      this.path.pop()
      this.skipWhitespace()
      const next = this.text[this.index]
      if (next === ',') {
        this.index++
        continue
      }
      if (next === '}') {
        this.index++
        return result
      }
      this.fail('invalid_json', 'expected "," or "}" in object')
    }
  }

  private parseArray(depth: number): JsonValue {
    this.expect('[')
    const result: JsonValue[] = []
    this.skipWhitespace()
    if (this.text[this.index] === ']') {
      this.index++
      return result
    }
    for (;;) {
      this.skipWhitespace()
      this.path.push(result.length)
      result.push(this.parseValue(depth + 1))
      this.path.pop()
      this.skipWhitespace()
      const next = this.text[this.index]
      if (next === ',') {
        this.index++
        continue
      }
      if (next === ']') {
        this.index++
        return result
      }
      this.fail('invalid_json', 'expected "," or "]" in array')
    }
  }

  private parseString(): string {
    this.expect('"')
    const text = this.text
    let chunkStart = this.index
    let result = ''
    for (;;) {
      if (this.index >= text.length) this.fail('invalid_json', 'unterminated string')
      const code = text.charCodeAt(this.index)
      if (code === 0x22) {
        result += text.slice(chunkStart, this.index)
        this.index++
        return result
      }
      if (code === 0x5c) {
        result += text.slice(chunkStart, this.index)
        this.index++
        const escape = text[this.index]
        switch (escape) {
          case '"': result += '"'; this.index++; break
          case '\\': result += '\\'; this.index++; break
          case '/': result += '/'; this.index++; break
          case 'b': result += '\b'; this.index++; break
          case 'f': result += '\f'; this.index++; break
          case 'n': result += '\n'; this.index++; break
          case 'r': result += '\r'; this.index++; break
          case 't': result += '\t'; this.index++; break
          case 'u': {
            this.index++
            result += this.parseUnicodeEscape()
            break
          }
          default:
            this.fail('invalid_json', `invalid string escape ${JSON.stringify(escape ?? '')}`)
        }
        chunkStart = this.index
        continue
      }
      if (code < 0x20) this.fail('invalid_json', 'unescaped control character in string')
      this.index++
    }
  }

  private parseUnicodeEscape(): string {
    const high = this.readHex4()
    if (high >= 0xd800 && high <= 0xdbff) {
      if (this.text[this.index] !== '\\' || this.text[this.index + 1] !== 'u') {
        this.fail('invalid_surrogate', 'high surrogate is not followed by a low surrogate escape')
      }
      this.index += 2
      const low = this.readHex4()
      if (low < 0xdc00 || low > 0xdfff) this.fail('invalid_surrogate', 'high surrogate is followed by a non-low surrogate')
      return String.fromCodePoint(0x10000 + ((high - 0xd800) << 10) + (low - 0xdc00))
    }
    if (high >= 0xdc00 && high <= 0xdfff) this.fail('invalid_surrogate', 'lone low surrogate escape')
    return String.fromCharCode(high)
  }

  private readHex4(): number {
    const digits = this.text.slice(this.index, this.index + 4)
    if (!/^[0-9a-fA-F]{4}$/.test(digits)) this.fail('invalid_json', 'invalid \\u escape')
    this.index += 4
    return Number.parseInt(digits, 16)
  }

  private parseNumber(): number {
    const rest = this.text.slice(this.index)
    const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest)
    const lexeme = match?.[0]
    if (lexeme === undefined) this.fail('invalid_json', 'invalid number')
    this.index += lexeme.length
    const next = this.text[this.index]
    if (next !== undefined && /[0-9.eE+-]/.test(next)) this.fail('invalid_json', 'invalid number')
    const value = Number(lexeme)
    if (!Number.isFinite(value)) this.fail('non_finite_number', `number ${lexeme} is not finite`)
    const floatForm = lexeme.includes('.') || /[eE]/.test(lexeme)
    if (floatForm) {
      this.floatLexemes.push([...this.path])
    } else if (!Number.isSafeInteger(value)) {
      this.fail('unsafe_integer', `integer ${lexeme} exceeds the safe integer range`)
    }
    return value
  }
}

function codePointOrder(left: string, right: string): number {
  if (left === right) return 0
  const leftPoints = [...left]
  const rightPoints = [...right]
  const limit = Math.min(leftPoints.length, rightPoints.length)
  for (let index = 0; index < limit; index += 1) {
    const a = leftPoints[index]?.codePointAt(0) ?? 0
    const b = rightPoints[index]?.codePointAt(0) ?? 0
    if (a !== b) return a < b ? -1 : 1
  }
  return leftPoints.length - rightPoints.length
}

function assertPlainObject(value: unknown, path: string): Record<string, JsonValue> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    fail('unsupported_value', `${path} is not a JSON object`, { path })
  }
  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) fail('unsupported_value', `${path} is not a plain object`, { path })
  return value as Record<string, JsonValue>
}

function encodeString(value: string): string {
  let result = '"'
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    if (character === '"') result += '\\"'
    else if (character === '\\') result += '\\\\'
    else if (code < 0x20) result += SHORT_ESCAPES[code] ?? `\\u${code.toString(16).padStart(4, '0')}`
    else if (code >= 0xd800 && code <= 0xdfff) fail('invalid_surrogate', 'string contains a lone surrogate')
    else result += character
  }
  return `${result}"`
}

/**
 * Python `repr(float)` for values a JSON document can carry. Only reached for
 * non-integral numbers; integral JSON numbers keep their integer form.
 */
function formatFloat(value: number): string {
  const [mantissa = '0', exponentText = '0'] = value.toExponential().split('e')
  const exponent = Number(exponentText)
  const sign = mantissa.startsWith('-') ? '-' : ''
  const digits = mantissa.replace('-', '').replace('.', '')
  const digitsText = digits.length > 0 ? digits : '0'
  const point = exponent + 1
  if (point > -4 && point <= 16) {
    if (point <= 0) return `${sign}0.${'0'.repeat(-point)}${digitsText}`
    if (point >= digitsText.length) return `${sign}${digitsText}${'0'.repeat(point - digitsText.length)}.0`
    return `${sign}${digitsText.slice(0, point)}.${digitsText.slice(point)}`
  }
  const head = digitsText[0] ?? '0'
  const rest = digitsText.slice(1)
  const exponentSign = exponent < 0 ? '-' : '+'
  const exponentDigits = Math.abs(exponent).toString().padStart(2, '0')
  return `${sign}${head}${rest === '' ? '' : `.${rest}`}e${exponentSign}${exponentDigits}`
}

function formatNumber(value: number, path: string): string {
  if (!Number.isFinite(value)) fail('non_finite_number', `${path} is not a finite number`, { path })
  if (Object.is(value, -0)) return '0'
  if (Number.isInteger(value)) {
    if (!Number.isSafeInteger(value)) fail('unsafe_integer', `${path} exceeds the safe integer range`, { path })
    return String(value)
  }
  return formatFloat(value)
}

function writeCanonical(value: unknown, depth: number, path: string): string {
  if (depth > MAX_CANONICAL_DEPTH) fail('nesting_too_deep', `${path} nests too deeply`, { path })
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') return formatNumber(value, path)
  if (typeof value === 'string') return encodeString(value)
  const indent = '  '.repeat(depth + 1)
  const closingIndent = '  '.repeat(depth)
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]'
    const items = value.map((item, index) => `${indent}${writeCanonical(item, depth + 1, `${path}[${index}]`)}`)
    return `[\n${items.join(',\n')}\n${closingIndent}]`
  }
  const object = assertPlainObject(value, path)
  const keys = Object.keys(object)
  if (keys.length === 0) return '{}'
  keys.sort(codePointOrder)
  const entries = keys.map((key) => {
    const item = object[key] as JsonValue
    return `${indent}${encodeString(key)}: ${writeCanonical(item, depth + 1, `${path}.${key}`)}`
  })
  return `{\n${entries.join(',\n')}\n${closingIndent}}`
}

/** Canonical JSON text without the trailing newline. */
export function canonicalJson(value: unknown): string {
  return writeCanonical(value, 0, '$')
}

/** `sha256:<hex>` over `canonicalJson(value) + "\n"`, matching the prototype digest. */
export function contentDigest(value: unknown): string {
  return `sha256:${sha256Hex(Buffer.from(`${canonicalJson(value)}\n`, 'utf8'))}`
}

/** Normalize an untrusted value into the declared JsonValue surface. */
export function asJsonValue(value: unknown, path = '$'): JsonValue {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('non_finite_number', `${path} is not finite`, { path })
    return value
  }
  if (Array.isArray(value)) return value.map((item, index) => asJsonValue(item, `${path}[${index}]`))
  const object = assertPlainObject(value, path)
  const normalized: Record<string, JsonValue> = {}
  for (const [key, item] of Object.entries(object)) normalized[key] = asJsonValue(item, `${path}.${key}`)
  return normalized
}
