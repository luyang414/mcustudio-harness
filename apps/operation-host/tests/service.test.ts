import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { runOperationHost, type OperationHostPort } from '../src/service.ts'
import { OPERATION_DATABASE_SCHEMA_VERSION, OPERATION_HOST_PROTOCOL_VERSION } from '../src/protocol.ts'

const roots: string[] = []

class TestPort implements OperationHostPort {
  readonly sent: unknown[] = []
  private listener: ((message: unknown) => void) | undefined
  get listening(): boolean { return this.listener !== undefined }

  postMessage(message: unknown): void { this.sent.push(message) }
  onMessage(listener: (message: unknown) => void): () => void {
    this.listener = listener
    return () => { this.listener = undefined }
  }
  send(message: unknown): void { this.listener?.(message) }
}

function lastReply(port: TestPort): Record<string, unknown> {
  return port.sent.at(-1) as Record<string, unknown>
}

function databasePath(): string {
  const root = mkdtempSync(join(tmpdir(), 'mcu-operation-host-'))
  roots.push(root)
  return join(root, 'operations.sqlite')
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

it('serves the DD-06 record surface and reports protocol and schema versions', async () => {
  const port = new TestPort()
  const host = runOperationHost({ port, databasePath: databasePath() })
  expect(port.sent[0]).toMatchObject({
    type: 'ready',
    protocolVersion: OPERATION_HOST_PROTOCOL_VERSION,
    schemaVersion: OPERATION_DATABASE_SCHEMA_VERSION,
  })
  expect(OPERATION_HOST_PROTOCOL_VERSION).toBe(4)
  expect(OPERATION_DATABASE_SCHEMA_VERSION).toBe(5)

  port.send({ id: 'submit-1', method: 'submitOperation', input: { projectId: 'p1', sessionId: 's1', requestId: 'r1' } })
  const submitted = lastReply(port)
  expect(submitted).toMatchObject({ id: 'submit-1', ok: true })
  const operationId = (submitted['result'] as { operationId: string }).operationId

  port.send({ id: 'log-1', method: 'appendLog', operationId, text: 'line one' })
  expect(lastReply(port)).toMatchObject({ id: 'log-1', ok: true, result: { seq: 1 } })
  port.send({ id: 'read-1', method: 'getOperation', operationId, afterLogSeq: 0, limit: 1 })
  const read = lastReply(port)
  expect(read).toMatchObject({ id: 'read-1', ok: true })
  expect((read['result'] as { operation: { lifecycle: string }; logs: unknown[] }).operation.lifecycle).toBe('waiting')
  expect((read['result'] as { logs: unknown[] }).logs).toHaveLength(1)

  const done = host.done
  port.send({ id: 'shutdown-1', method: 'shutdown' })
  await done
  expect(lastReply(port)).toMatchObject({ id: 'shutdown-1', ok: true, result: { stopped: true } })
  expect(port.listening).toBe(false)
})

it('returns bounded, coded errors for invalid requests without closing the host', async () => {
  const port = new TestPort()
  const host = runOperationHost({ port, databasePath: databasePath() })
  port.send({ id: 'bad-1', method: 'submitOperation', input: { projectId: '', sessionId: 's1', requestId: 'r1' } })
  expect(lastReply(port)).toMatchObject({ id: 'bad-1', ok: false })
  expect(typeof lastReply(port)['error']).toBe('string')

  port.send({ id: 'bad-2', method: 'getOperation', operationId: 'op-missing' })
  expect(lastReply(port)).toMatchObject({ id: 'bad-2', ok: false, code: 'NOT_FOUND' })

  port.send({ id: 'bad-3', method: 'not-a-method' })
  expect(lastReply(port)).toMatchObject({ id: 'bad-3', ok: false, code: 'INTERNAL' })

  expect(port.listening).toBe(true)
  port.send({ id: 'shutdown-1', method: 'shutdown' })
  await host.done
  expect(port.listening).toBe(false)
})

it('refuses to read an operation through another project id', async () => {
  const port = new TestPort()
  const host = runOperationHost({ port, databasePath: databasePath() })
  port.send({ id: 'submit-1', method: 'submitOperation', input: { projectId: 'p1', sessionId: 's1', requestId: 'r1' } })
  const operationId = (lastReply(port)['result'] as { operationId: string }).operationId
  // 同工程可读。
  port.send({ id: 'read-own', method: 'getOperation', operationId, projectId: 'p1' })
  expect(lastReply(port)).toMatchObject({ id: 'read-own', ok: true })
  // 另一个工程 id 不能读、也不能在列表里看到。
  port.send({ id: 'read-other', method: 'getOperation', operationId, projectId: 'p2' })
  expect(lastReply(port)).toMatchObject({ id: 'read-other', ok: false, code: 'NOT_FOUND' })
  port.send({ id: 'list-other', method: 'listOperations', projectId: 'p2' })
  expect((lastReply(port)['result'] as { operations: unknown[] }).operations).toEqual([])
  port.send({ id: 'shutdown-1', method: 'shutdown' })
  await host.done
})

it('rejects a config snapshot that does not match the request project', async () => {
  const port = new TestPort()
  const host = runOperationHost({ port, databasePath: databasePath() })
  port.send({
    id: 'register-1',
    method: 'registerBuildConfig',
    snapshot: { projectId: 'other', projectRoot: 'C:\\project', buildConfigId: 'gcc-make', revision: 1 },
  })
  expect(lastReply(port)).toMatchObject({ id: 'register-1', ok: false, code: 'STALE_CONTEXT' })
  port.send({ id: 'shutdown-1', method: 'shutdown' })
  await host.done
})
