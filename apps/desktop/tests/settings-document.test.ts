import { mkdirSync, mkdtempSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SettingsDocument } from '../src/settings-document.js'
import { preferencesFileFor, readPreferences, writePreferences } from '../src/preferences.js'

function fixture(confirm = async () => true, readOnly = false) {
  const dir = mkdtempSync(join(tmpdir(), 'settings-document-'))
  const manager = new SettingsDocument(dir, async () => '', confirm, readOnly)
  const file = join(dir, 'settings-document.json')
  const edit = (patch: Record<string, unknown>) => {
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    Object.assign(doc.preferences, patch)
    writeFileSync(file, JSON.stringify(doc))
  }
  return { dir, manager, file, edit }
}

describe('settings document', () => {
  it('tells the user to open the settings document before the first apply', async () => {
    const f = fixture()
    await expect(f.manager.handle({ op: 'apply' })).rejects.toThrow('请先打开设置文档')
  })

  it('accepts edits to explanatory text without applying it as a preference', async () => {
    const f = fixture()
    await f.manager.handle({ op: 'open' })
    const doc = JSON.parse(readFileSync(f.file, 'utf8'))
    doc.unsupported = 'Local note'
    doc.preferences.uiTheme = { fontSize: 19 }
    writeFileSync(f.file, JSON.stringify(doc))
    await expect(f.manager.handle({ op: 'apply' })).resolves.toMatchObject({ applied: true })
    expect(readPreferences(f.dir).uiTheme?.fontSize).toBe(19)
    expect(readFileSync(preferencesFileFor(f.dir), 'utf8')).not.toContain('Local note')
  })

  it('applies model, terminal, chat and notification sections through strict validation', async () => {
    const f = fixture()
    await f.manager.handle({ op: 'open' })
    const valid = { uiModels: { hidden: [{ providerId: 'local', modelId: 'default' }],
      overrides: [{ providerId: 'local', modelId: 'default', vision: true, reasoning: false }] },
      uiTerminal: { shell: 'pwsh', scrollbackLines: 16000 }, uiChat: { composerSize: 'roomy' }, uiNotifications: { approval: false } }
    for (const invalid of [{ uiModels: { hidden: [{ providerId: '', modelId: 'default' }] } },
      { uiTerminal: { shell: 'invalid' } }, { uiChat: { composerSize: 'invalid' } }, { uiNotifications: { approval: 'no' } }]) {
      f.edit({ ...valid, ...invalid })
      await expect(f.manager.handle({ op: 'apply' })).rejects.toThrow('Invalid settings field')
      expect(readPreferences(f.dir).uiChat).toBeUndefined()
    }
    f.edit(valid)
    await expect(f.manager.handle({ op: 'apply' })).resolves.toMatchObject({ applied: true })
    expect(readPreferences(f.dir)).toMatchObject(valid)
  })

  it('rejects an oversized edit made during native confirmation before applying preferences', async () => {
    const f = fixture(async () => { writeFileSync(f.file, ' '.repeat(1024 * 1024 + 1)); return true })
    await f.manager.handle({ op: 'open' })
    f.edit({ defaultPermissionMode: 'danger-full-access' })
    await expect(f.manager.handle({ op: 'apply' })).rejects.toThrow('exceeds 1 MiB')
    expect(readPreferences(f.dir).defaultPermissionMode).toBeUndefined()
  })

  it('does not apply a confirmed permission change after the originating frame goes away', async () => {
    let active = true
    const f = fixture(async () => { active = false; return true })
    await f.manager.handle({ op: 'open' })
    f.edit({ defaultPermissionMode: 'danger-full-access' })
    await expect(f.manager.handle({ op: 'apply' }, () => active)).rejects.toThrow('Inactive settings frame')
    expect(readPreferences(f.dir).defaultPermissionMode).toBeUndefined()
  })
  it('backs up saved edits and creates a current baseline after a preferences conflict', async () => {
    const f = fixture()
    await f.manager.handle({ op: 'open' })
    f.edit({ uiTheme: { fontSize: 19 } })
    const edited = readFileSync(f.file, 'utf8')
    writePreferences(f.dir, { developerToolsEnabled: true, uiTheme: { fontSize: 16 } })
    await expect(f.manager.handle({ op: 'apply' })).rejects.toThrow(/changed/u)

    const refreshed = await f.manager.handle({ op: 'refresh' })

    expect(refreshed).toMatchObject({ opened: true, backupFileName: expect.stringMatching(/^settings-document\..*\.backup\.json$/u) })
    if (!('backupFileName' in refreshed) || refreshed.backupFileName === undefined) throw new Error('Expected backup')
    expect(readFileSync(join(f.dir, refreshed.backupFileName), 'utf8')).toBe(edited)
    expect(JSON.parse(readFileSync(f.file, 'utf8')).preferences.uiTheme.fontSize).toBe(16)
    f.edit({ uiTheme: { fontSize: 19 } })
    await f.manager.handle({ op: 'apply' })
    expect(readPreferences(f.dir)).toMatchObject({ developerToolsEnabled: true, uiTheme: { fontSize: 19 } })
  })

  it('can refresh invalid JSON without losing it or changing effective preferences', async () => {
    const f = fixture()
    const effective = readPreferences(f.dir)
    await f.manager.handle({ op: 'open' })
    writeFileSync(f.file, '{unfinished edits')
    await f.manager.handle({ op: 'refresh' })
    const backup = readdirSync(f.dir).find(file => file.endsWith('.backup.json'))
    expect(backup).toBeDefined()
    expect(readFileSync(join(f.dir, backup!), 'utf8')).toBe('{unfinished edits')
    expect(readPreferences(f.dir)).toEqual(effective)
  })

  it('keeps saved edits and backup when refreshing the document cannot replace it', async () => {
    const f = fixture()
    const effective = readPreferences(f.dir)
    await f.manager.handle({ op: 'open' })
    f.edit({ developerToolsEnabled: true })
    const edited = readFileSync(f.file, 'utf8')
    mkdirSync(`${f.file}.tmp`)
    await expect(f.manager.handle({ op: 'refresh' })).rejects.toThrow()
    expect(readFileSync(f.file, 'utf8')).toBe(edited)
    expect(readdirSync(f.dir).filter(file => file.endsWith('.backup.json'))).toHaveLength(1)
    expect(readPreferences(f.dir)).toEqual(effective)
  })

  it('preserves unapplied edits when the open command is triggered again', async () => {
    const f = fixture()
    await f.manager.handle({ op: 'open' })
    f.edit({ uiTheme: { fontSize: 19 } })
    const edited = readFileSync(f.file, 'utf8')

    await f.manager.handle({ op: 'open' })

    expect(readFileSync(f.file, 'utf8')).toBe(edited)
    expect(JSON.parse(readFileSync(f.file, 'utf8')).preferences.uiTheme.fontSize).toBe(19)
  })

  it('allows a second edit after successful apply without discarding the document', async () => {
    const f = fixture()
    await f.manager.handle({ op: 'open' })
    f.edit({ uiTheme: { fontSize: 18 } })
    await f.manager.handle({ op: 'apply' })
    f.edit({ uiTheme: { fontSize: 17 } })

    expect(await f.manager.handle({ op: 'apply' })).toEqual({ applied: true, restartHostRequired: false })
    expect(readPreferences(f.dir).uiTheme?.fontSize).toBe(17)
  })

  it('exports only supported nonsecret settings and preserves unknown stored fields', async () => {
    const { dir, manager, file, edit } = fixture()
    writeFileSync(preferencesFileFor(dir), JSON.stringify({ developerToolsEnabled: true, apiKey: 'secret', uiTheme: { fontSize: 14, future: 'retain' }, defaultModelSelection: { providerId: 'p', modelId: 'm', baseUrl: 'https://secret' } }))
    expect(await manager.handle({ op: 'open' })).toEqual({ opened: true })
    expect(readFileSync(file, 'utf8')).not.toMatch(/secret|future|defaultModelSelection/u)
    edit({ uiTheme: { fontSize: 18 } })
    expect(await manager.handle({ op: 'apply' })).toEqual({ applied: true, restartHostRequired: false })
    expect(readPreferences(dir).uiTheme?.fontSize).toBe(18)
    expect(JSON.parse(readFileSync(preferencesFileFor(dir), 'utf8'))).toMatchObject({ apiKey: 'secret', uiTheme: { future: 'retain' } })
  })
  it('rejects invalid JSON, unknown fields, stale revisions and arbitrary paths without writes', async () => {
    const f = fixture()
    await f.manager.handle({ op: 'open' })
    f.edit({ token: 'bad' })
    await expect(f.manager.handle({ op: 'apply' })).rejects.toThrow(/field/u)
    await expect(f.manager.handle({ op: 'open', path: 'elsewhere' })).rejects.toThrow(/request/u)
    writeFileSync(f.file, '{')
    await expect(f.manager.handle({ op: 'apply' })).rejects.toThrow()
    unlinkSync(f.file)
    await f.manager.handle({ op: 'open' })
    writePreferences(f.dir, { developerToolsEnabled: false })
    await expect(f.manager.handle({ op: 'apply' })).rejects.toThrow(/changed/u)
    expect(readPreferences(f.dir).developerToolsEnabled).toBe(false)
  })
  it('reports native open errors and retains the document for correction', async () => {
    const f = fixture()
    const manager = new SettingsDocument(f.dir, async () => 'No editor', async () => true, false)
    await expect(manager.handle({ op: 'open' })).rejects.toThrow('No editor')
    expect(readFileSync(f.file, 'utf8')).toContain('schemaVersion')
  })
  it('requires full access confirmation and rechecks revision after the dialog', async () => {
    const f = fixture(async () => false)
    await f.manager.handle({ op: 'open' }); f.edit({ defaultPermissionMode: 'danger-full-access' })
    await expect(f.manager.handle({ op: 'apply' })).rejects.toThrow(/cancel/u)
    expect(readPreferences(f.dir).defaultPermissionMode).toBeUndefined()
    const ro = fixture(async () => true, true)
    await ro.manager.handle({ op: 'open' }); ro.edit({ defaultPermissionMode: 'danger-full-access' })
    await expect(ro.manager.handle({ op: 'apply' })).rejects.toThrow(/read-only/u)
    const conflict = fixture(async () => { writePreferences(conflict.dir, { developerToolsEnabled: false }); return true })
    await conflict.manager.handle({ op: 'open' }); conflict.edit({ defaultPermissionMode: 'danger-full-access' })
    await expect(conflict.manager.handle({ op: 'apply' })).rejects.toThrow(/changed/u)
  })
  it('validates fields without sanitizer fallback and flags environment restart', async () => {
    const f = fixture()
    await f.manager.handle({ op: 'open' }); f.edit({ uiTheme: { fontSize: 999 } })
    await expect(f.manager.handle({ op: 'apply' })).rejects.toThrow(/field/u)
    unlinkSync(f.file)
    await f.manager.handle({ op: 'open' }); f.edit({ uiEnvironment: { agentDir: join(f.dir, 'pi') } })
    expect(await f.manager.handle({ op: 'apply' })).toEqual({ applied: true, restartHostRequired: true })
  })
  it('keeps effective preferences and edits when atomic save fails', async () => {
    const f = fixture()
    writePreferences(f.dir, { developerToolsEnabled: true })
    await f.manager.handle({ op: 'open' }); f.edit({ developerToolsEnabled: false })
    mkdirSync(`${preferencesFileFor(f.dir)}.tmp`)
    await expect(f.manager.handle({ op: 'apply' })).rejects.toThrow()
    expect(readPreferences(f.dir).developerToolsEnabled).toBe(true)
    expect(JSON.parse(readFileSync(f.file, 'utf8')).preferences.developerToolsEnabled).toBe(false)
  })
})
