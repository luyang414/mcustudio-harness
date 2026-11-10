export class PocFailure extends Error {}

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new PocFailure(message)
}

export function assertEquals<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) throw new PocFailure(`${message}: expected ${String(expected)}, got ${String(actual)}`)
}

export function assertIncludes(haystack: string, needle: string, message: string): void {
  if (!haystack.includes(needle)) throw new PocFailure(`${message}: ${JSON.stringify(needle)} not found`)
}

/** 跑一个具名步骤，打印 PASS/FAIL 与耗时；失败即抛。 */
export async function step<T>(name: string, run: () => Promise<T> | T): Promise<T> {
  const started = Date.now()
  try {
    const value = await run()
    console.log(`PASS ${name} (${Date.now() - started}ms)`)
    return value
  } catch (error) {
    console.error(`FAIL ${name} (${Date.now() - started}ms)`)
    throw error
  }
}

export function report(ok: boolean): never {
  console.log(ok ? 'RESULT PASS' : 'RESULT FAIL')
  process.exit(ok ? 0 : 1)
}
