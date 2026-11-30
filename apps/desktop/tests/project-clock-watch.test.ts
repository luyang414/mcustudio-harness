import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import * as clockWatch from '../src/project-clock-watch.ts'

const roots: string[] = []
const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('project clock watcher', () => {
  it('notifies after mcustudio.json is replaced by rename', async () => {
    const root = mkdtempSync(join(tmpdir(), 'clock-watch-'))
    roots.push(root)
    let calls = 0
    const stop = clockWatch.watchProjectClockConfig(root, () => { calls += 1 })
    try {
      writeFileSync(join(root, 'mcustudio.json'), '{}')
      await wait(500)
      expect(calls).toBeGreaterThan(0)

      const before = calls
      const temporary = join(root, '.mcustudio.json.tmp')
      writeFileSync(temporary, '{"clock":{"format":"mcu-clock-config/1"}}')
      renameSync(temporary, join(root, 'mcustudio.json'))
      await wait(500)
      expect(calls).toBeGreaterThan(before)
    } finally {
      stop()
    }
  })

  it('starts watching before the first snapshot and delivers only the active session after a switch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'clock-watch-'))
    roots.push(root)
    const events: string[] = []
    const target = clockWatch.createProjectClockWatch(sessionId => events.push(sessionId), 100)
    const config = join(root, 'mcustudio.json')
    try {
      const revision = target.readSnapshot(root, 'first', () => {
        writeFileSync(config, '{"clock":{"values":{"APB_DIV":"div1"}}}')
        return 'initial'
      })
      expect(revision).toBe('initial')
      await expect.poll(() => events, { timeout: 1500 }).toEqual(['first'])

      writeFileSync(config, '{"clock":{"values":{"APB_DIV":"div2"}}}')
      target.readSnapshot(root, 'second', () => undefined)
      writeFileSync(config, '{"clock":{"values":{"APB_DIV":"div4"}}}')
      writeFileSync(config, '{"clock":{"values":{"APB_DIV":"div8"}}}')
      await expect.poll(() => events, { timeout: 1500 }).toEqual(['first', 'second'])
      await wait(200)
      expect(events).toEqual(['first', 'second'])
    } finally {
      target.close()
    }
  })
})
