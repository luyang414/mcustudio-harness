import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { createRunTemp } from './run-temp.mjs'

function fixture(t) {
  const parent = mkdtempSync(join(tmpdir(), 'mcustudio-temp-test-'))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  return parent
}

test('disposes only its own workspace and supports repeat disposal', (t) => {
  const parent = fixture(t)
  const old = join(parent, 'mcustudio-desktop-legacy')
  mkdirSync(old)
  const first = createRunTemp('pack', parent)
  const second = createRunTemp('cdp', parent)
  writeFileSync(join(first.path, 'file'), 'staged')
  assert.equal(first.dispose(), true)
  assert.equal(first.dispose(), true)
  assert.equal(existsSync(first.path), false)
  assert.equal(existsSync(second.path), true)
  assert.equal(existsSync(old), true)
})

test('reclaims aged abandoned runs on startup and preserves live owners and marked children', (t) => {
  const parent = fixture(t)
  const live = createRunTemp('cdp', parent)
  const created = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { createRunTemp } from ${JSON.stringify(new URL('./run-temp.mjs', import.meta.url).href)};
    const parent = process.argv[1];
    const orphan = createRunTemp('pack', parent);
    const recent = createRunTemp('pack', parent);
    const window = createRunTemp('cdp', parent);
    window.trackProcess(Number(process.argv[2]));
    console.log(JSON.stringify([orphan.path, recent.path, window.path]));
  `, parent, String(process.pid)], { encoding: 'utf8' })
  assert.equal(created.status, 0, created.stderr)
  const [orphan, recent, window] = JSON.parse(created.stdout)
  const old = new Date(Date.now() - 48 * 60 * 60 * 1000)
  for (const path of [orphan, window, live.path]) utimesSync(join(dirname(path), '.owner.json'), old, old)
  const unmarked = join(dirname(dirname(orphan)), 'pack-99999999-AbCd12')
  mkdirSync(unmarked)
  createRunTemp('pack', parent)
  assert.equal(existsSync(orphan), false)
  for (const path of [recent, window, live.path, unmarked]) assert.equal(existsSync(path), true, path)
})

test('refuses a linked workspace without touching its target', (t) => {
  const parent = fixture(t)
  const run = createRunTemp('cdp', parent)
  const outside = join(parent, 'keep')
  mkdirSync(outside)
  const preserved = join(outside, 'evidence')
  writeFileSync(preserved, 'keep')
  rmSync(run.path, { recursive: true })
  symlinkSync(outside, run.path, process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => run.dispose(), /temporary directory/i)
  assert.equal(readFileSync(preserved, 'utf8'), 'keep')
})
