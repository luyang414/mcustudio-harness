import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { UnavailableInputMonitor, WatchInputMonitor } from '../src/input-monitor.ts'

const roots: string[] = []

function directory(): string {
  const root = mkdtempSync(join(tmpdir(), 'mcu-monitor-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('Windows input monitor', () => {
  it('arms a root and reports a change observed before the seal', async () => {
    const root = directory()
    const monitor = new WatchInputMonitor({ barrierTimeoutMs: 4_000 })
    const armed = monitor.arm([root])
    expect(armed).toMatchObject({ ready: true, errors: [] })
    writeFileSync(join(root, 'main.c'), 'int main(void) { return 0; }\n')
    // 给 ReadDirectoryChangesW 一点投递时间；seal 的屏障只保证顺序，不保证无延迟。
    await new Promise(resolve => setTimeout(resolve, 150))
    const seal = await monitor.seal('op-1')
    monitor.close()
    expect(seal.changed).toBe(true)
    expect(seal.complete).toBe(true)
    expect(seal.changes.some(change => change.relativePath.includes('main.c'))).toBe(true)
    expect(seal.barrierMs.every(value => Number.isFinite(value))).toBe(true)
  })

  it('reports a clean window when nothing changed', async () => {
    const root = directory()
    const monitor = new WatchInputMonitor({ barrierTimeoutMs: 4_000 })
    monitor.arm([root])
    const seal = await monitor.seal('op-2')
    monitor.close()
    expect(seal).toMatchObject({ changed: false, complete: true, overflow: false })
  })

  it('reports a similarly named project file instead of treating it as a barrier', async () => {
    const root = directory()
    const monitor = new WatchInputMonitor({ barrierTimeoutMs: 4_000 })
    monitor.arm([root])
    writeFileSync(join(root, '.mcu-barrier-local.mk'), 'all:\n')
    await new Promise(resolve => setTimeout(resolve, 150))
    const seal = await monitor.seal('op-file')
    monitor.close()
    // 只有本轮监测器创建的屏障目录才该被过滤；同前缀的普通输入必须照常报告。
    expect(seal.changed).toBe(true)
    expect(seal.changes.some(change => change.relativePath.includes('.mcu-barrier-local.mk'))).toBe(true)
  })

  it('reports incomplete coverage instead of claiming a clean window when arming fails', async () => {
    const monitor = new WatchInputMonitor({ barrierTimeoutMs: 100 })
    const armed = monitor.arm([join(directory(), 'missing-directory')])
    expect(armed.ready).toBe(false)
    expect(armed.errors.length).toBeGreaterThan(0)
    const seal = await monitor.seal('op-3')
    monitor.close()
    expect(seal.complete).toBe(false)
  })

  it('never claims coverage when monitoring is unavailable', async () => {
    const monitor = new UnavailableInputMonitor()
    expect(monitor.arm(['C:\\project']).ready).toBe(false)
    expect((await monitor.seal()).complete).toBe(false)
  })
})
