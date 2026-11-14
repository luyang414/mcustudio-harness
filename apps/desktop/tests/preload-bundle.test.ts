import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '../../..')
describe('sandbox preload bundle', () => {
  it('loads both bridges using only the sandbox electron module', () => {
    execFileSync(process.execPath, ['scripts/build-desktop-preload.mjs'], { cwd: root })
    const code = readFileSync(resolve(root, 'apps/desktop/lib/preload.cjs'), 'utf8')
    for (const dsh of [false, true]) {
      const bridges: Record<string, Record<string, unknown>> = {}
      const calls: string[] = []
      const sandbox = {
        require: (id: string) => {
          if (id !== 'electron') throw new Error(`sandbox forbids ${id}`)
          return { contextBridge: { exposeInMainWorld: (name: string, value: Record<string, unknown>) => { bridges[name] = value } },
            ipcRenderer: { sendSync: () => undefined, invoke: (channel: string) => { calls.push(channel); return Promise.resolve() } } }
        },
        process: { argv: dsh ? ['--local-dsh-host'] : [], platform: 'linux', isMainFrame: true },
        location: { protocol: 'dsh-local:', host: 'app' }, window: { localStorage: { setItem() {} } },
        console, module: { exports: {} }, exports: {},
      }
      runInNewContext(code, sandbox)
      const bridge = bridges[dsh ? 'localDshHost' : 'mcuDesktop']!
      expect(typeof bridge['getView']).toBe('function')
      expect(bridge).not.toHaveProperty('require')
      expect(bridge).not.toHaveProperty('invoke')
      ;(bridge['getView'] as () => void)()
      expect(calls).toContain('desktop:get-view')
      expect(() => runInNewContext('require("./windows-layout.js")', sandbox)).toThrow('sandbox forbids')
    }
  })
})
