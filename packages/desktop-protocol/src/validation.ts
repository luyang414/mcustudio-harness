/** 校验基础设施：内部抛 `Invalid`，对外只返回 `Result`，调用方不需要 try/catch。 */

import {
  MAX_ID_CHARS,
  MAX_PATH_CHARS,
  MAX_TEXT_CHARS,
} from './constants.js'

/** 线路错误码；与桌面计划第 4 节一致，新增必须同时改协议版本。 */
export type WireErrorCode =
  | 'protocol-mismatch'
  | 'bad-params'
  | 'not-ready'
  | 'busy'
  | 'unknown-method'
  | 'not-found'
  | 'host-exit'
  | 'timeout'

export interface WireError {
  readonly code: WireErrorCode
  readonly message: string
}

/** 校验失败只有两种码：协议版本不符与参数非法。 */
export type ValidationCode = Extract<WireErrorCode, 'protocol-mismatch' | 'bad-params'>

export interface ValidationIssue {
  readonly code: ValidationCode
  readonly path: string
  readonly message: string
}

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ValidationIssue }

export class Invalid extends Error {
  /** 不含路径的原始原因；`message` 保留 `path: reason` 便于日志定位。 */
  readonly reason: string

  constructor(
    readonly path: string,
    reason: string,
    readonly code: ValidationCode = 'bad-params',
  ) {
    super(`${path}: ${reason}`)
    this.name = 'Invalid'
    this.reason = reason
  }
}

export function fail(path: string, message: string): never {
  throw new Invalid(path, message)
}

export function protocolFail(path: string, message: string): never {
  throw new Invalid(path, message, 'protocol-mismatch')
}

export function guard<T>(run: () => T): Result<T> {
  try {
    return { ok: true, value: run() }
  } catch (error) {
    if (error instanceof Invalid) {
      return {
        ok: false,
        error: { code: error.code, path: error.path, message: error.reason },
      }
    }
    throw error
  }
}

export function child(path: string, key: string): string {
  return path === '' ? key : `${path}.${key}`
}

/** 在另一个校验器内部复用结果：失败时以原路径与错误码重新抛出。 */
export function unwrap<T>(result: Result<T>): T {
  if (result.ok) return result.value
  throw new Invalid(result.error.path, result.error.message, result.error.code)
}

export function item(path: string, index: number): string {
  return `${path}[${index}]`
}

export function recordAt(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(path, 'expected an object')
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    fail(path, 'expected a plain object')
  }
  return value as Record<string, unknown>
}

export interface StringOptions {
  readonly min?: number
  readonly max?: number
}

export function stringAt(value: unknown, path: string, options: StringOptions = {}): string {
  const min = options.min ?? 1
  const max = options.max ?? MAX_ID_CHARS
  if (typeof value !== 'string') fail(path, 'expected a string')
  if (value.length < min) fail(path, `expected at least ${min} characters`)
  if (value.length > max) fail(path, `expected at most ${max} characters`)
  return value
}

export function idAt(value: unknown, path: string): string {
  return stringAt(value, path, { min: 1, max: MAX_ID_CHARS })
}

export function pathAt(value: unknown, path: string): string {
  return stringAt(value, path, { min: 1, max: MAX_PATH_CHARS })
}

export function textAt(value: unknown, path: string): string {
  return stringAt(value, path, { min: 0, max: MAX_TEXT_CHARS })
}

export function boolAt(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') fail(path, 'expected a boolean')
  return value
}

export interface IntOptions {
  readonly min?: number
  readonly max?: number
}

export function numberAt(value: unknown, path: string, options: { min?: number; max?: number } = {}): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(path, 'expected finite number')
  if (options.min !== undefined && value < options.min) fail(path, `expected >= ${options.min}`)
  if (options.max !== undefined && value > options.max) fail(path, `expected <= ${options.max}`)
  return value
}

export function intAt(value: unknown, path: string, options: IntOptions = {}): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail(path, 'expected a safe integer')
  const min = options.min ?? Number.MIN_SAFE_INTEGER
  const max = options.max ?? Number.MAX_SAFE_INTEGER
  if (value < min) fail(path, `expected >= ${min}`)
  if (value > max) fail(path, `expected <= ${max}`)
  return value
}

export function enumAt<T extends string>(value: unknown, path: string, allowed: readonly T[]): T {
  if (typeof value !== 'string') fail(path, 'expected a string')
  if (!(allowed as readonly string[]).includes(value)) {
    fail(path, `expected one of ${allowed.join(' | ')}`)
  }
  return value as T
}

export function literalAt<T extends string | number | boolean>(
  value: unknown,
  path: string,
  expected: T,
): T {
  if (value !== expected) fail(path, `expected ${String(expected)}`)
  return expected
}

export function arrayAt<T>(
  value: unknown,
  path: string,
  read: (entry: unknown, entryPath: string) => T,
): readonly T[] {
  if (!Array.isArray(value)) fail(path, 'expected an array')
  return value.map((entry, index) => read(entry, item(path, index)))
}

export function stringArrayAt(value: unknown, path: string): readonly string[] {
  return arrayAt(value, path, (entry, entryPath) => pathAt(entry, entryPath))
}

/** 只接受缺省（undefined）；显式的 null 视为契约偏离，避免两侧对“空”理解不同。 */
export function optionalAt<T>(
  value: unknown,
  path: string,
  read: (entry: unknown, entryPath: string) => T,
): T | undefined {
  if (value === undefined) return undefined
  return read(value, path)
}

/** 某些帧要求字段必须存在，即使值为 undefined 也不接受。 */
export function presentAt(record: Record<string, unknown>, key: string, path: string): unknown {
  if (!(key in record)) fail(child(path, key), 'required')
  return record[key]
}
