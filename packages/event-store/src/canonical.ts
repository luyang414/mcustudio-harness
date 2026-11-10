import { createHash } from 'node:crypto'

/** 只接受可稳定序列化的 JSON 值；Date/BigInt/函数/undefined 全部拒绝。 */
export function assertJsonValue(value: unknown, path = '$'): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`${path}: non-finite number is not allowed`)
    return
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertJsonValue(item, `${path}[${index}]`))
    return
  }
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value)
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError(`${path}: only plain objects are allowed`)
    }
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined) throw new TypeError(`${path}.${key}: undefined is not allowed`)
      assertJsonValue(item, `${path}.${key}`)
    }
    return
  }
  throw new TypeError(`${path}: unsupported value of type ${typeof value}`)
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeValue)
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>
    const target: Record<string, unknown> = {}
    for (const key of Object.keys(source).sort()) target[key] = canonicalizeValue(source[key])
    return target
  }
  return value
}

/** 键序稳定的 JSON：同一逻辑值在任何进程产生同一哈希。 */
export function canonicalJson(value: unknown): string {
  assertJsonValue(value)
  return JSON.stringify(canonicalizeValue(value))
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}
