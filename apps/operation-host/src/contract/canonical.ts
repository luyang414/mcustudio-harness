/**
 * `digestSpecVersion=1` 的规范化 JSON 与摘要。
 *
 * 规则来源：docs/mcu-studio/design/设备操作契约-影响策略与工具面.md §2、§7。
 * 摘要必须能在闸口处独立重算，因此这里不依赖任何调用方传入的规范化结果。
 *
 * 规范化：
 * - 字符串做 Unicode NFC；
 * - 对象键按 Unicode 码点顺序排序，排序不依赖运行时默认比较（非 BMP 字符在
 *   JS 默认排序下按 UTF-16 码元比较，与码点顺序不一致）；
 * - 数组默认保序；元素全是带整数 `order` 的对象时按 `order` 排序；
 *   `writeScopes` 按码点顺序排序；
 * - 数字只接受整数（计划里的大小、计数、修订都是整数，浮点会让两侧实现分叉）；
 * - `undefined` 直接报错：静默丢字段会让两份不同计划算出同一摘要。
 */
import { createHash } from 'node:crypto'

export const DIGEST_SPEC_VERSION = '1'

export class CanonicalizationError extends Error {}

export function compareCodePoints(left: string, right: string): number {
  const leftPoints = Array.from(left, character => character.codePointAt(0) ?? 0)
  const rightPoints = Array.from(right, character => character.codePointAt(0) ?? 0)
  const shared = Math.min(leftPoints.length, rightPoints.length)
  for (let index = 0; index < shared; index += 1) {
    const a = leftPoints[index] ?? 0
    const b = rightPoints[index] ?? 0
    if (a !== b) return a - b
  }
  return leftPoints.length - rightPoints.length
}

function canonicalize(value: unknown, key: string | undefined): unknown {
  if (value === undefined) throw new CanonicalizationError('canonical JSON does not accept undefined')
  if (typeof value === 'string') return value.normalize('NFC')
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new CanonicalizationError(`canonical JSON only accepts safe integers: ${String(value)}`)
    return value
  }
  if (typeof value === 'boolean' || value === null) return value
  if (Array.isArray(value)) {
    const items = value.map(item => canonicalize(item, key))
    const ordered = items.every(item => typeof item === 'object' && item !== null && !Array.isArray(item)
      && Number.isInteger((item as Record<string, unknown>)['order']))
    if (ordered && items.length > 1) {
      items.sort((a, b) => (a as { order: number }).order - (b as { order: number }).order)
    } else if (key === 'writeScopes' && items.every(item => typeof item === 'string')) {
      items.sort((a, b) => compareCodePoints(a as string, b as string))
    }
    return items
  }
  if (typeof value === 'object') {
    const source = value as Record<string, unknown>
    const out: Record<string, unknown> = {}
    for (const name of Object.keys(source).sort(compareCodePoints)) out[name] = canonicalize(source[name], name)
    return out
  }
  throw new CanonicalizationError(`canonical JSON does not accept ${typeof value}`)
}

function serialize(node: unknown): string {
  if (Array.isArray(node)) return `[${node.map(serialize).join(',')}]`
  if (typeof node === 'object' && node !== null) {
    const record = node as Record<string, unknown>
    return `{${Object.keys(record).sort(compareCodePoints).map(name => `${JSON.stringify(name)}:${serialize(record[name])}`).join(',')}}`
  }
  return JSON.stringify(node)
}

/** 规范化后的 JSON 文本；同一对象在任何语言侧都应得到同一串。 */
export function canonicalJson(value: unknown): string {
  return serialize(canonicalize(value, undefined))
}

/** `SHA-256(canonicalJSON(value))`，小写十六进制。 */
export function digestOf(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')
}

/** 对任意文本取 SHA-256（文件内容、请求摘要等）。 */
export function sha256OfText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}
