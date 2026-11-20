import { expect, it, vi } from 'vitest'
import { OPERATION_DATABASE_SCHEMA_VERSION, OPERATION_HOST_PROTOCOL_VERSION } from '@agent-desktop/operation-host/protocol'
import { OperationHostLifecycle, type OperationHostProcessLike } from '../src/operation-host-lifecycle.ts'
import { OperationJobRegistry } from '../src/operation-job-registry.ts'

// 用共享常量而不是字面量：schema 升级时用例跟随实现，不因版本号变化误报。
const READY = {
  type: 'ready',
  protocolVersion: OPERATION_HOST_PROTOCOL_VERSION,
  schemaVersion: OPERATION_DATABASE_SCHEMA_VERSION,
}

class FakeProcess implements OperationHostProcessLike {
  readonly pid = 2048
  private readonly listeners = new Map<string, Set<(value: unknown) => void>>()
  readonly sent: unknown[] = []
  killed = false

  postMessage(message: unknown): void {
    this.sent.push(message)
    if ((message as { method?: string }).method === 'shutdown') queueMicrotask(() => this.emit('exit', 0))
  }
  kill(): void { this.killed = true; queueMicrotask(() => this.emit('exit', 1)) }
  on(event: 'message' | 'exit', listener: (value: unknown) => void): void {
    const group = this.listeners.get(event) ?? new Set()
    group.add(listener)
    this.listeners.set(event, group)
  }
  off(event: 'message' | 'exit', listener: (value: unknown) => void): void {
    this.listeners.get(event)?.delete(listener)
  }
  emit(event: 'message' | 'exit', value: unknown): void {
    for (const listener of this.listeners.get(event) ?? []) listener(value)
  }
}

it('waits for the operation host to open storage and gracefully stops it before app exit', async () => {
  const child = new FakeProcess()
  const exited: number[] = []
  const host = new OperationHostLifecycle({ spawn: () => child, onExit: code => exited.push(code), shutdownTimeoutMs: 500 })
  const starting = host.start()
  child.emit('message', READY)
  await starting
  expect(host.running).toBe(true)

  const stopping = host.stop()
  expect(child.sent).toContainEqual({ id: 'desktop-shutdown', method: 'shutdown' })
  await stopping
  expect(host.running).toBe(false)
  expect(exited).toEqual([0])
  expect(child.killed).toBe(false)
})

it('kills a host that does not stop before the bounded shutdown deadline', async () => {
  const child = new FakeProcess()
  child.postMessage = message => { child.sent.push(message) }
  const host = new OperationHostLifecycle({ spawn: () => child, shutdownTimeoutMs: 10, killTimeoutMs: 100 })
  const starting = host.start()
  child.emit('message', READY)
  await starting
  await host.stop()
  expect(child.killed).toBe(true)
  expect(host.running).toBe(false)
})

it('rejects incompatible host protocol and terminates the child', async () => {
  const child = new FakeProcess()
  const host = new OperationHostLifecycle({ spawn: () => child, startupTimeoutMs: 100 })
  const starting = host.start()
  child.emit('message', { type: 'ready', protocolVersion: 9, schemaVersion: 2 })
  await expect(starting).rejects.toThrow(/protocol/)
  expect(child.killed).toBe(true)
})

it('fails fast when the host exits before reporting ready instead of waiting for the startup deadline', async () => {
  const child = new FakeProcess()
  // 启动超时远大于用例时长：只要实现退回「等超时」，这里就会超时失败。
  const host = new OperationHostLifecycle({ spawn: () => child, startupTimeoutMs: 60_000 })
  const starting = host.start()
  child.emit('exit', 3)
  await expect(starting).rejects.toThrow(/before ready/)
  expect(host.running).toBe(false)
})

it('stops a host that no longer accepts shutdown messages', async () => {
  const child = new FakeProcess()
  const host = new OperationHostLifecycle({ spawn: () => child, shutdownTimeoutMs: 5_000, killTimeoutMs: 1_000 })
  const starting = host.start()
  child.emit('message', READY)
  await starting
  // 子进程已崩溃、退出事件尚未派发时，postMessage 可能抛错；停止不得因此失败。
  child.postMessage = message => {
    child.sent.push(message)
    throw new Error('utility process has been destroyed')
  }
  await host.stop()
  expect(child.killed).toBe(true)
  expect(host.running).toBe(false)
})

it('treats a host that already exited as stopped without waiting again', async () => {
  const child = new FakeProcess()
  const host = new OperationHostLifecycle({ spawn: () => child, shutdownTimeoutMs: 60_000 })
  const starting = host.start()
  child.emit('message', READY)
  await starting
  child.emit('exit', 0)
  await host.stop()
  expect(host.running).toBe(false)
})

it('duplicates the Job from the current Host before acknowledging it and can stop it after disconnect', async () => {
  const child = new FakeProcess()
  const received: unknown[] = []
  let activeCount = 1
  const duplicateFromHost = vi.fn(() => 500n)
  const jobs = new OperationJobRegistry({
    duplicateFromHost, activeProcessCount: () => activeCount,
    terminate: vi.fn(() => { activeCount = 0 }), close: vi.fn(),
  })
  const host = new OperationHostLifecycle({ spawn: () => child, jobs, onMessage: message => received.push(message) })
  const starting = host.start()
  child.emit('message', READY)
  await starting

  const prepared = { type: 'build-job-prepared', operationId: 'op-1', pid: 2048, jobHandle: '4096' }
  child.emit('message', prepared)
  expect(received).toEqual([prepared])
  expect(duplicateFromHost).toHaveBeenCalledWith(child.pid, 4096n)
  expect(child.sent).toContainEqual({ type: 'build-job-accepted', operationId: 'op-1' })

  child.emit('exit', 0)
  expect(host.send({ type: 'late' })).toBe(false)
  expect(jobs.has('op-1')).toBe(true)
  await host.stopRetainedJobs()
  expect(jobs.has('op-1')).toBe(false)
})
