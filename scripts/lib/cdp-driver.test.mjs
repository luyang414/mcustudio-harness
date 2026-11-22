import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { launchApp } from './cdp-driver.mjs'
import { createRunTemp } from './run-temp.mjs'

function setup(t, start) {
  const parent = fs.mkdtempSync(join(tmpdir(), 'mcustudio-cdp-test-'))
  const temporary = createRunTemp('cdp', parent)
  const exists = fs.existsSync
  t.mock.method(fs, 'existsSync', () => true)
  t.mock.method(childProcess, 'spawn', start)
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    fs.rmSync(parent, { recursive: true, force: true })
  })
  return { temporary, exists }
}

test('cleans the workspace when Electron fails to start', async (t) => {
  const { temporary, exists } = setup(t, () => {
    const app = new EventEmitter()
    app.kill = () => false
    queueMicrotask(() => {
      app.emit('error', new Error('synthetic spawn failure'))
      app.emit('close', -1)
    })
    return app
  })
  t.mock.method(globalThis, 'fetch', async () => ({ json: async () => [] }))
  await assert.rejects(launchApp({ temporary }), /synthetic spawn failure/)
  assert.equal(exists(temporary.path), false)
})

test('awaits the Electron close event before removing the shared workspace', async (t) => {
  const { temporary, exists } = setup(t, () => {
    const app = new EventEmitter()
    app.kill = () => queueMicrotask(() => {
      assert.equal(exists(temporary.path), true)
      app.emit('close', 0)
    })
    return app
  })
  t.mock.method(globalThis, 'fetch', async () => ({
    json: async () => [{ type: 'page', webSocketDebuggerUrl: 'ws://unused' }],
  }))
  const originalWebSocket = globalThis.WebSocket
  globalThis.WebSocket = class {
    constructor() { queueMicrotask(() => this.onopen()) }
    close() {}
  }
  t.after(() => { globalThis.WebSocket = originalWebSocket })
  const app = await launchApp({ temporary })
  await app.close()
  assert.equal(exists(temporary.path), false)
})
