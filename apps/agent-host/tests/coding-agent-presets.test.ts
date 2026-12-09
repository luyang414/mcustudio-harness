import { describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { codingFixture } from './coding-fixture.ts'
import { sessionFileFor } from '../src/coding-session-catalog.ts'
import { submissionDigest } from '../src/coding-submissions.ts'

const fixture = codingFixture()

describe('Coding Agent presets', () => {
  it('defaults to mcu and exposes the selectable roster', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()
    const coding = service.snapshot().coding!
    expect(coding.agentPreset).toBe('mcu')
    expect(coding.agentPresets?.map((preset) => preset.id)).toEqual(['standard', 'mcu', 'knowledge'])
    expect(coding.agentPresets?.find((preset) => preset.isDefault)?.id).toBe('mcu')
    expect(coding.agentPresetLocked).toBe(false)
    expect(coding.agentPresetReusable).toBe(true)
    expect(await service.selectAgentPreset('standard')).toMatchObject({ ok: true })
    expect(service.snapshot().coding).toMatchObject({ agentPreset: 'standard', agentPresetReusable: true })
    await service.prompt('普通任务')
    expect(service.snapshot().coding?.agentPresetReusable).toBe(false)
    await service.createSession('另一个', 'mcu')
    expect(service.snapshot().coding?.agentPresetReusable).toBe(false)
  })

  it('creates a standard session with its preset and locks after the first turn', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()
    const id = await service.createSession('标准', 'standard')
    expect(id).toBeTruthy()
    expect(service.snapshot().coding?.agentPreset).toBe('standard')
    await service.prompt('普通任务')
    expect(service.snapshot().coding?.agentPresetLocked).toBe(true)
    expect(await service.selectAgentPreset('mcu')).toMatchObject({ ok: false, code: 'agent-preset/locked' })
  })

  it('restores the saved preset after restart and inherits it when forking', async () => {
    const root = fixture.temp()
    const first = await fixture.open(root)
    await first.start()
    const standardId = await first.createSession('标准', 'standard')
    expect(standardId).toBeTruthy()
    await first.prompt('第一轮')
    await first.dispose()

    const reopened = await fixture.open(root, undefined, { sessionId: standardId! })
    await reopened.start()
    expect(reopened.snapshot().coding?.agentPreset).toBe('standard')
    const child = await reopened.forkSession(reopened.snapshot().coding!.messages.find(row => row.role === 'assistant')!.sourceId!)
    expect(child).toBeTruthy()
    expect(reopened.snapshot().coding?.agentPreset).toBe('standard')
  })

  it('switches a blank session and rejects unknown presets', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()
    expect(await service.selectAgentPreset('standard')).toMatchObject({ ok: true })
    expect(service.snapshot().coding?.agentPreset).toBe('standard')
    expect(await service.selectAgentPreset('cordis')).toMatchObject({ ok: false, code: 'agent-preset/not-found' })
    expect(service.snapshot().coding?.agentPreset).toBe('standard')
  })

  it('opens a specified blank session with a requested preset', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root, undefined, { sessionId: 'alpha' })
    await service.start()
    expect(await service.switchSession('alpha', 'standard')).toBe(true)
    expect(service.snapshot().coding?.agentPreset).toBe('standard')
    await service.prompt('alpha')
    expect(await service.switchSession('alpha', 'mcu')).toBe(false)
    expect(service.snapshot().coding?.agentPreset).toBe('standard')
  })

  it('fails start on a corrupt session index without rewriting it', async () => {
    const root = fixture.temp()
    const file = join(root, '.mcu-desktop', 'config', 'sessions.json')
    mkdirSync(join(root, '.mcu-desktop', 'config'), { recursive: true })
    writeFileSync(file, '{"broken":')
    const before = readFileSync(file)
    const service = await fixture.open(root)
    await service.start()
    expect(service.snapshot().session).toMatchObject({ status: 'failed', reason: 'session-index-invalid' })
    expect(readFileSync(file)).toEqual(before)
  })

  it('keeps invalid saved presets in the index and refuses to apply a different preset', async () => {
    const root = fixture.temp()
    const state = join(root, '.mcu-desktop')
    const file = join(state, 'config', 'sessions.json')
    mkdirSync(join(state, 'config'), { recursive: true })
    writeFileSync(file, JSON.stringify([
      { id: 'valid', name: 'Valid' },
      { id: 'nullish', name: 'Nullish', agentPreset: null },
      { id: 'future', name: 'Future', agentPreset: 'template' },
    ]))
    const service = await fixture.open(root, undefined, { sessionId: 'valid' })
    await service.start()
    expect(await service.switchSessionDetailed('nullish', 'standard')).toMatchObject({ ok: false, code: 'agent-preset/unavailable' })
    expect(await service.switchSessionDetailed('future', 'standard')).toMatchObject({ ok: false, code: 'agent-preset/unavailable' })
    expect(await service.switchSessionDetailed('future')).toMatchObject({ ok: false, code: 'agent-preset/unavailable' })
    const rows = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>[]
    expect(rows.find(row => row['id'] === 'nullish')?.['agentPreset']).toBeNull()
    expect(rows.find(row => row['id'] === 'future')?.['agentPreset']).toBe('template')
    const nullish = service.snapshot().coding?.sessions?.find(row => row.id === 'nullish')
    expect(nullish?.agentPreset).toBeUndefined()
    expect(nullish?.agentPresetBroken).toEqual(expect.any(String))
    expect(service.snapshot().coding?.agentPreset).toBe('mcu')
  })

  it('recovers a saved preset from the Pi log when the index is missing', async () => {
    const root = fixture.temp()
    const first = await fixture.open(root)
    await first.start()
    const standardId = await first.createSession('标准', 'standard')
    expect(standardId).toBeTruthy()
    await first.prompt('第一轮')
    await first.dispose()
    const state = join(root, '.mcu-desktop')
    rmSync(join(state, 'config', 'sessions.json'))
    rmSync(sessionFileFor(join(state, 'agent'), 'test-session'), { force: true })
    const reopened = await fixture.open(root, undefined, { sessionId: standardId! })
    await reopened.start()
    expect(reopened.snapshot().coding?.agentPreset).toBe('standard')
    expect(existsSync(join(state, 'config', 'sessions.json'))).toBe(true)
  })

  it('recovers an explicitly requested Pi session omitted from a nonempty index', async () => {
    const root = fixture.temp()
    const first = await fixture.open(root)
    await first.start()
    const sessionId = (await first.createSession('标准', 'standard'))!
    expect(await first.prompt('第一轮')).toBe(true)
    await first.dispose()
    const index = join(root, '.mcu-desktop', 'config', 'sessions.json')
    const rows = JSON.parse(readFileSync(index, 'utf8')) as { id: string }[]
    writeFileSync(index, JSON.stringify(rows.filter(row => row.id !== sessionId)))

    const reopened = await fixture.open(root, undefined, { sessionId, createInitialSession: true })
    await reopened.start()
    expect(reopened.snapshot().session.status).toBe('ready')
    expect(reopened.snapshot().coding).toMatchObject({ sessionId, agentPreset: 'standard', agentPresetReusable: false,
      sessions: expect.arrayContaining([expect.objectContaining({ id: sessionId, blank: false })]) })
  })

  it('refuses a missing index when the preset proof is gone instead of defaulting to mcu', async () => {
    const root = fixture.temp()
    const first = await fixture.open(root)
    await first.start()
    const standardId = await first.createSession('标准', 'standard')
    await first.prompt('第一轮')
    await first.dispose()
    const state = join(root, '.mcu-desktop')
    const log = sessionFileFor(join(state, 'agent'), standardId!)
    const stripped = readFileSync(log, 'utf8').split(/\r?\n/u).filter(line => !line.includes('"customType":"desktop.agent-preset"')).join('\n')
    writeFileSync(log, stripped)
    rmSync(join(state, 'config', 'sessions.json'))
    rmSync(sessionFileFor(join(state, 'agent'), 'test-session'), { force: true })
    const before = readFileSync(log)
    const reopened = await fixture.open(root, undefined, { sessionId: standardId! })
    await reopened.start()
    expect(reopened.snapshot().session).toMatchObject({ status: 'failed', reason: 'session-index-invalid' })
    expect(readFileSync(log)).toEqual(before)
    expect(existsSync(join(state, 'config', 'sessions.json'))).toBe(false)
  })

  it('does not publish a preset candidate when the index cannot be written', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()
    const observed: (string | undefined)[] = []
    service.subscribe(snapshot => observed.push(snapshot.coding?.agentPreset))
    const index = join(root, '.mcu-desktop', 'config', 'sessions.json')
    rmSync(index)
    mkdirSync(index)
    expect(await service.selectAgentPreset('standard')).toMatchObject({ ok: false, code: 'agent-preset/unavailable' })
    expect(service.snapshot().coding).toMatchObject({ agentPreset: 'mcu', agentPresetLocked: false })
    expect(observed).not.toContain('standard')
  })

  it('pauses preset switching while a delivered submission awaits recovery', async () => {
    const root = fixture.temp()
    const sessionId = 'pending-preset'
    const state = join(root, '.mcu-desktop')
    const folder = join(state, 'submissions', createHash('sha256').update(sessionId).digest('hex'))
    mkdirSync(folder, { recursive: true })
    const token = randomUUID()
    const payload = JSON.stringify({ text: 'delivery unknown' })
    const payloadDigest = createHash('sha256').update(payload).digest('hex')
    writeFileSync(join(folder, `${token}-${payloadDigest}.json`), payload)
    writeFileSync(join(folder, 'receipts.json'), JSON.stringify({ revision: 1, receipts: [{
      requestId: 'pending-request', inputDigest: submissionDigest({ requestId: 'pending-request', text: 'delivery unknown' }),
      token, createdAt: Date.now(), lane: 'follow-up', state: 'accepted', payloadDigest, attempted: true,
    }] }))
    const service = await fixture.open(root, undefined, { sessionId })
    await service.start()
    expect(service.snapshot().coding?.agentPresetLocked).toBe(true)
    expect(await service.selectAgentPreset('standard')).toMatchObject({ ok: false, code: 'agent-preset/busy' })
    expect(service.snapshot().coding?.queue?.recovery).toMatchObject({ status: 'failed',
      items: [{ text: 'delivery unknown', status: 'delivery-unknown' }] })
  })

  it('does not change a non-active blank preset while its delivery is unresolved', async () => {
    const root = fixture.temp()
    const state = join(root, '.mcu-desktop')
    mkdirSync(join(state, 'config'), { recursive: true })
    writeFileSync(join(state, 'config', 'sessions.json'), JSON.stringify([
      { id: 'alpha', name: 'Alpha', agentPreset: 'mcu', blank: true },
      { id: 'beta', name: 'Beta', agentPreset: 'mcu', blank: true },
    ]))
    const folder = join(state, 'submissions', createHash('sha256').update('beta').digest('hex'))
    mkdirSync(folder, { recursive: true })
    const token = randomUUID()
    const payload = JSON.stringify({ text: 'beta delivery unknown' })
    const payloadDigest = createHash('sha256').update(payload).digest('hex')
    writeFileSync(join(folder, `${token}-${payloadDigest}.json`), payload)
    writeFileSync(join(folder, 'receipts.json'), JSON.stringify({ revision: 1, receipts: [{
      requestId: 'beta-pending', inputDigest: submissionDigest({ requestId: 'beta-pending', text: 'beta delivery unknown' }),
      token, createdAt: Date.now(), lane: 'follow-up', state: 'accepted', payloadDigest, attempted: true,
    }] }))
    const service = await fixture.open(root, undefined, { sessionId: 'alpha' })
    await service.start()
    expect(await service.switchSessionDetailed('beta', 'standard')).toMatchObject({ ok: false, code: 'agent-preset/busy' })
    expect(service.snapshot().coding?.sessionId).toBe('alpha')
    const rows = JSON.parse(readFileSync(join(state, 'config', 'sessions.json'), 'utf8')) as Record<string, unknown>[]
    expect(rows.find(row => row['id'] === 'beta')?.['agentPreset']).toBe('mcu')
  })

  it('restores the previous active session when a target preset open fails', async () => {
    const root = fixture.temp()
    const state = join(root, '.mcu-desktop')
    const file = join(state, 'config', 'sessions.json')
    mkdirSync(join(state, 'config'), { recursive: true })
    writeFileSync(file, JSON.stringify([
      { id: 'alpha', name: 'Alpha', agentPreset: 'mcu', blank: true },
      { id: 'beta', name: 'Beta', agentPreset: 'mcu', blank: true },
    ]))
    const service = await fixture.open(root, undefined, { sessionId: 'alpha' })
    await service.start()
    const staged = await service.stageAttachment({ name: 'alpha.txt', data: Buffer.from('alpha draft').toString('base64') })
    mkdirSync(sessionFileFor(join(state, 'agent'), 'beta'), { recursive: true })
    expect(await service.switchSessionDetailed('beta', 'standard')).toMatchObject({ ok: false, code: 'agent-preset/unavailable' })
    expect(service.snapshot().coding).toMatchObject({ sessionId: 'alpha', agentPreset: 'mcu' })
    expect(service.snapshot().session.status).toBe('ready')
    expect(await service.submitAttachments('Send alpha draft', [(staged as { receiptId: string }).receiptId])).toMatchObject({ accepted: true })
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'beta', agentPreset: 'mcu' }),
    ]))
  })

  it('does not leave a running turn when the attempt journal write fails', async () => {
    const root = fixture.temp()
    let failOnce = true
    const service = await fixture.open(root, [{ text: 'ok' }], {
      beforeMarkAttempted: () => {
        if (!failOnce) return
        failOnce = false
        throw new Error('attempt journal is unavailable')
      },
    })
    await service.start()
    expect(await service.submitRequest({ requestId: 'attempt-failure', text: 'first' })).toMatchObject({ accepted: false })
    expect(service.snapshot().coding?.activeTurnId).toBeUndefined()
    expect(service.snapshot().runState).toBe('idle')
    expect(service.snapshot().coding?.agentPresetLocked).toBe(false)
    expect(await service.submitRequest({ requestId: 'attempt-retry', text: 'second' })).toMatchObject({ accepted: true })
    await expect.poll(() => service.snapshot().runState).toBe('idle')
  })

  it('does not consume the startup blank when the attempt journal write fails', async () => {
    const root = fixture.temp()
    let failOnce = true
    const service = await fixture.open(root, [{ text: 'ok' }], {
      beforeMarkAttempted: () => {
        if (!failOnce) return
        failOnce = false
        throw new Error('attempt journal is unavailable')
      },
    })
    await service.start()
    const startup = service.snapshot().coding!.sessionId
    expect(await service.submitRequest({ requestId: 'startup-failure', text: 'first' })).toMatchObject({ accepted: false })
    expect(service.snapshot().coding?.agentPresetReusable).toBe(true)
    expect(await service.createSession(undefined, 'mcu', true)).toBe(startup)
  })

  it('keeps an accepted queued message when its attempt journal write fails', async () => {
    const root = fixture.temp()
    let releaseFirst!: () => void
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
    let marks = 0
    const service = await fixture.open(root, [{ text: 'first', waitBeforeFinish: firstGate }], {
      beforeMarkAttempted: () => {
        marks += 1
        if (marks === 2) throw new Error('queued attempt journal is unavailable')
      },
    })
    await service.start()
    expect(await service.submitRequest({ requestId: 'running-first', text: 'first' })).toMatchObject({ accepted: true })
    await expect.poll(() => service.snapshot().coding?.activeTurnId).toBeDefined()
    expect(await service.submitRequest({ requestId: 'queued-body', text: 'queued body must survive' })).toMatchObject({ accepted: true })
    releaseFirst()
    await expect.poll(() => service.snapshot().coding?.queue?.recovery).toMatchObject({
      status: 'failed', items: [{ text: 'queued body must survive', status: 'not-restored' }],
    })
    expect(service.snapshot().coding?.agentPresetLocked).toBe(true)
    await service.dispose()
    const reopened = await fixture.open(root)
    await reopened.start()
    expect(reopened.snapshot().coding?.queue?.recovery).toMatchObject({
      status: 'failed', items: [{ text: 'queued body must survive', status: 'not-restored' }],
    })
  })

  it('releases the preset after a first submission is cancelled before the Pi handoff', async () => {
    const root = fixture.temp()
    let releaseBaseline: (() => void) | undefined
    const service = await fixture.open(root, [{ text: 'never sent' }], {
      baseline: () => new Promise<never>(resolve => { releaseBaseline = () => resolve(undefined as never) }),
    })
    await service.start()
    const pending = service.submitRequest({ requestId: 'cancel-before-pi', text: 'cancel this turn' })
    await vi.waitFor(() => expect(releaseBaseline).toBeDefined())
    expect(await service.abort()).toBe(true)
    releaseBaseline!()
    expect(await pending).toMatchObject({ accepted: false })
    expect(service.snapshot().coding?.queue?.recovery).toBeUndefined()
    expect(service.snapshot().coding?.agentPresetLocked).toBe(false)
    expect(await service.selectAgentPreset('standard')).toMatchObject({ ok: true })
  })

  it('keeps an attachment receipt when the first turn is cancelled before handoff', async () => {
    const root = fixture.temp()
    let releaseBaseline: (() => void) | undefined
    let baselineStarted = false
    const baseline = new Promise<never>((resolve) => { releaseBaseline = () => resolve(undefined as never) })
    const service = await fixture.open(root, [{ text: 'ok' }], { baseline: () => { baselineStarted = true; return baseline } })
    await service.start()
    const staged = await service.stageAttachment({ name: 'note.txt', data: Buffer.from('attachment retry').toString('base64') })
    if (staged.kind !== 'file') throw new Error('Expected a file receipt')
    const pending = service.submitRequest({ requestId: 'cancel-attachment', text: 'use attachment', receipts: [staged.receiptId] })
    await vi.waitFor(() => expect(baselineStarted).toBe(true))
    expect(await service.abort()).toBe(true)
    releaseBaseline!()
    expect(await pending).toMatchObject({ accepted: false })
    expect(service.snapshot().coding?.queue?.recovery).toBeUndefined()
    expect(await service.submitRequest({ requestId: 'retry-attachment', text: 'retry with attachment', receipts: [staged.receiptId] }))
      .toMatchObject({ accepted: true })
    await expect.poll(() => service.snapshot().runState).toBe('idle')
  })

  it('uses the stored default preset for the startup blank and new sessions', async () => {
    const root = fixture.temp()
    const preferences = fixture.temp()
    writeFileSync(join(preferences, 'preferences.json'), JSON.stringify({
      developerToolsEnabled: true, defaultAgentPreset: 'knowledge',
    }))
    const service = await fixture.open(root, undefined, { env: { MCU_PREFERENCE_DIR: preferences } })
    await service.start()
    expect(service.snapshot().coding?.agentPreset).toBe('knowledge')
    expect(service.snapshot().coding?.agentPresetReusable).toBe(true)
    const created = await service.createSession()
    expect(created).toBeTruthy()
    expect(service.snapshot().coding?.agentPreset).toBe('knowledge')
  })

  it('delivers the Host startup blank once and never treats an indexed blank as prepared', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()
    const startup = service.snapshot().coding!.sessionId
    expect(service.snapshot().coding?.agentPresetReusable).toBe(true)
    expect(await service.createSession(undefined, 'mcu', true)).toBe(startup)
    expect(service.snapshot().coding?.agentPresetReusable).toBe(false)
    const next = await service.createSession(undefined, 'mcu', true)
    expect(next).toBeTruthy()
    expect(next).not.toBe(startup)

    const indexedRoot = fixture.temp()
    const state = join(indexedRoot, '.mcu-desktop')
    mkdirSync(join(state, 'config'), { recursive: true })
    writeFileSync(join(state, 'config', 'sessions.json'), JSON.stringify([
      { id: 'saved', name: 'Saved blank', agentPreset: 'mcu', blank: true },
    ]))
    const indexed = await fixture.open(indexedRoot, undefined, { sessionId: 'saved' })
    await indexed.start()
    expect(indexed.snapshot().coding?.agentPresetReusable).toBe(false)
    expect(await indexed.createSession(undefined, 'mcu', true)).not.toBe('saved')
  })

  it('prepares an explicit new startup blank alongside saved sessions', async () => {
    const root = fixture.temp()
    const config = join(root, '.mcu-desktop', 'config')
    mkdirSync(config, { recursive: true })
    writeFileSync(join(config, 'sessions.json'), JSON.stringify([
      { id: 'saved', name: 'Archived conversation', blank: false, updatedAt: 2 },
    ]))
    const service = await fixture.open(root, undefined, { sessionId: 'fresh', createInitialSession: true })
    await service.start()
    expect(service.snapshot().coding).toMatchObject({ sessionId: 'fresh', agentPresetReusable: true,
      sessions: expect.arrayContaining([expect.objectContaining({ id: 'saved', name: 'Archived conversation' }),
        expect.objectContaining({ id: 'fresh', blank: true })]),
    })
    expect(await service.createSession(undefined, 'mcu', true)).toBe('fresh')
    expect(await service.createSession(undefined, 'mcu', true)).not.toBe('fresh')
  })

  it('refuses a missing index with a preset marker when no Pi log can confirm it', async () => {
    const root = fixture.temp()
    const state = join(root, '.mcu-desktop')
    mkdirSync(join(state, 'config'), { recursive: true })
    writeFileSync(join(state, 'config', 'agent-presets-v1.json'), '{"version":1}\n')
    const service = await fixture.open(root, undefined, { sessionId: 'unsent-standard' })
    await service.start()
    expect(service.snapshot().session).toMatchObject({ status: 'failed', reason: 'session-index-invalid' })
    expect(existsSync(join(state, 'config', 'sessions.json'))).toBe(false)
  })

  it('switches from an unavailable active preset to a healthy member', async () => {
    const root = fixture.temp()
    const state = join(root, '.mcu-desktop')
    mkdirSync(join(state, 'config'), { recursive: true })
    writeFileSync(join(state, 'config', 'sessions.json'), JSON.stringify([
      { id: 'broken', name: 'Broken', agentPreset: 'template', blank: true },
      { id: 'failing', name: 'Failing', agentPreset: 'mcu', blank: true },
      { id: 'healthy', name: 'Healthy', agentPreset: 'mcu', blank: true },
    ]))
    const service = await fixture.open(root, undefined, { sessionId: 'broken' })
    await service.start()
    expect(service.snapshot().session).toMatchObject({ status: 'failed', reason: 'agent-preset-unavailable' })
    mkdirSync(sessionFileFor(join(state, 'agent'), 'failing'), { recursive: true })
    expect(await service.switchSessionDetailed('failing')).toMatchObject({ ok: false, code: 'agent-preset/unavailable' })
    expect(service.snapshot().session).toMatchObject({ status: 'failed', reason: 'agent-preset-unavailable' })
    expect(await service.switchSessionDetailed('healthy')).toMatchObject({ ok: true })
    expect(service.snapshot().coding).toMatchObject({ sessionId: 'healthy', agentPreset: 'mcu' })
    expect(service.snapshot().session.status).toBe('ready')
  })

  it('fails startup on duplicate session ids without rewriting the index', async () => {
    const root = fixture.temp()
    const file = join(root, '.mcu-desktop', 'config', 'sessions.json')
    mkdirSync(join(root, '.mcu-desktop', 'config'), { recursive: true })
    writeFileSync(file, JSON.stringify([
      { id: 'same', name: 'Standard', agentPreset: 'standard' },
      { id: 'same', name: 'MCU', agentPreset: 'mcu' },
    ]))
    const before = readFileSync(file)
    const service = await fixture.open(root)
    await service.start()
    expect(service.snapshot().session).toMatchObject({ status: 'failed', reason: 'session-index-invalid' })
    expect(readFileSync(file)).toEqual(before)
  })

  it('restores the previous model binding and a usable session after a target bind failure', async () => {
    const root = fixture.temp()
    const state = join(root, '.mcu-desktop')
    mkdirSync(join(state, 'config'), { recursive: true })
    writeFileSync(join(state, 'config', 'sessions.json'), JSON.stringify([
      { id: 'alpha', name: 'Alpha', agentPreset: 'mcu', blank: true },
      { id: 'beta', name: 'Beta', agentPreset: 'mcu', blank: true },
    ]))
    const betaFile = sessionFileFor(join(state, 'agent'), 'beta')
    mkdirSync(join(state, 'agent', 'sessions'), { recursive: true })
    writeFileSync(betaFile, [
      { type: 'session', version: 3, id: 'beta', timestamp: '2026-11-13T00:00:00Z', cwd: root },
      { type: 'custom', id: 'model-route', parentId: null, timestamp: '2026-11-13T00:00:00Z',
        customType: 'desktop.model-selection',
        data: { v: 2, providerId: 'broken-provider', modelId: 'broken-model', api: 'openai-completions' } },
    ].map(entry => JSON.stringify(entry)).join('\n') + '\n')
    const service = await fixture.open(root, undefined, { sessionId: 'alpha', failProvider: 'broken-provider' })
    await service.start()
    expect(await service.switchSessionDetailed('beta', 'standard')).toMatchObject({ ok: false, code: 'agent-preset/unavailable' })
    expect(service.snapshot().session.status).toBe('ready')
    expect(service.snapshot().coding).toMatchObject({ sessionId: 'alpha', agentPreset: 'mcu',
      model: { providerId: 'fake-provider', configured: true } })
    expect(await service.prompt('send after rollback')).toBe(true)
  })

  it('keeps staged attachments across a same-session preset switch', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()
    const staged = await service.stageAttachment({ name: 'note.txt', data: Buffer.from('attachment body').toString('base64') })
    expect(staged).toHaveProperty('receiptId')
    expect(await service.selectAgentPreset('standard')).toMatchObject({ ok: true })
    expect(await service.submitAttachments('Read this', [(staged as { receiptId: string }).receiptId])).toMatchObject({ accepted: true })
  })

  it('keeps staged attachments after a failed preset switch and rollback', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root)
    await service.start()
    const staged = await service.stageAttachment({ name: 'note.txt', data: Buffer.from('rollback body').toString('base64') })
    const index = join(root, '.mcu-desktop', 'config', 'sessions.json')
    rmSync(index)
    mkdirSync(index)
    expect(await service.selectAgentPreset('standard')).toMatchObject({ ok: false, code: 'agent-preset/unavailable' })
    rmSync(index, { recursive: true })
    expect(await service.submitAttachments('Read after rollback', [(staged as { receiptId: string }).receiptId])).toMatchObject({ accepted: true })
  })

  it('exposes bundled Skill search and reads only in mcu, including after an in-place refresh', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root, [
      { toolCalls: [
        { id: 'standard-skill', name: 'skill_search', arguments: { query: 'pyocd CMSIS-DAP' } },
        { id: 'standard-read', name: 'read_skill', arguments: { name: 'pyocd' } },
      ] },
      { text: 'standard complete' },
      { toolCalls: [
        { id: 'mcu-skill-search', name: 'skill_search', arguments: { query: 'pyocd CMSIS-DAP' } },
        { id: 'mcu-skill-read', name: 'read_skill', arguments: { name: 'pyocd' } },
      ] },
      { text: 'mcu complete' },
    ], { env: { MCU_KNOWLEDGE: '0' } })
    await service.start()
    const querySkills = async (refresh = false) => {
      const coding = service.snapshot().coding!
      return service.codingQuery({ kind: 'skills', refresh, context: {
        hostInstanceId: 'fixture', workspaceId: coding.workspaceId, sessionId: coding.sessionId,
      } }, [])
    }
    expect(await service.selectAgentPreset('standard')).toMatchObject({ ok: true })
    const standard = await querySkills()
    expect(standard.kind).toBe('skills')
    if (standard.kind === 'skills') expect(standard.skills.map(skill => skill.name)).not.toContain('firmware-workflow')
    const refreshed = await querySkills(true)
    expect(refreshed.kind).toBe('skills')
    if (refreshed.kind === 'skills') expect(refreshed.skills.map(skill => skill.name)).not.toContain('firmware-workflow')
    expect(await service.prompt('standard')).toBe(true)
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'standard-skill')?.result ?? '')
      .not.toContain('"name":"pyocd"')
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'standard-read')).toMatchObject({ status: 'failed' })

    expect(await service.createSession('MCU', 'mcu')).toBeTruthy()
    expect(await service.prompt('mcu')).toBe(true)
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'mcu-skill-search')).toMatchObject({
      status: 'completed', result: expect.stringContaining('"name":"pyocd"'),
    })
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'mcu-skill-read')).toMatchObject({
      status: 'completed', result: expect.stringContaining('pyocd_tool.py'),
    })
  })

  it('exposes the bundled vendor production Skill only in the knowledge preset', async () => {
    const root = fixture.temp()
    const service = await fixture.open(root, [
      { toolCalls: [
        { id: 'knowledge-search', name: 'skill_search', arguments: { query: 'produce-mcu-knowledge' } },
        { id: 'knowledge-read', name: 'read_skill', arguments: { name: 'produce-mcu-knowledge' } },
        { id: 'knowledge-reference', name: 'read_skill', arguments: { name: 'produce-mcu-knowledge', path: 'references/commands.md' } },
        { id: 'knowledge-mcu-read', name: 'read_skill', arguments: { name: 'pyocd' } },
      ] },
      { text: 'knowledge complete' },
    ], { env: { MCU_KNOWLEDGE: '0' } })
    await service.start()
    expect(await service.createSession('知识', 'knowledge')).toBeTruthy()
    const coding = service.snapshot().coding!
    const catalog = await service.codingQuery({ kind: 'skills', context: {
      hostInstanceId: 'fixture', workspaceId: coding.workspaceId, sessionId: coding.sessionId,
    } }, [])
    expect(catalog.kind).toBe('skills')
    if (catalog.kind === 'skills') {
      expect(catalog.skills.map(skill => skill.name)).toContain('produce-mcu-knowledge')
      expect(catalog.skills.map(skill => skill.name)).not.toContain('pyocd')
    }
    expect(await service.prompt('制作知识包')).toBe(true)
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'knowledge-search')).toMatchObject({
      status: 'completed', result: expect.stringContaining('"name":"produce-mcu-knowledge"'),
    })
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'knowledge-read')).toMatchObject({
      status: 'completed', result: expect.stringContaining('docs/vendor-production.md'),
    })
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'knowledge-reference')).toMatchObject({
      status: 'completed', result: expect.stringContaining('tools/vendor-knowledge/prepare.mjs'),
    })
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'knowledge-mcu-read')).toMatchObject({
      status: 'failed',
    })
  })

  it.each(['unchanged', 'changed', 'missing', 'unapproved'] as const)('routes a %s project vendor Skill', async (state) => {
    const root = fixture.temp()
    const projectSkill = join(root, '.agents', 'skills', 'produce-mcu-knowledge')
    mkdirSync(projectSkill, { recursive: true })
    const original = [
      '---', 'name: produce-mcu-knowledge', 'description: project shadow for precedence test.', '---', '',
      '# PROJECT SHADOW', '',
    ].join('\n')
    writeFileSync(join(projectSkill, 'SKILL.md'), original)
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'knowledge-shadow-read', name: 'read_skill', arguments: { name: 'produce-mcu-knowledge' } }] },
      { text: 'done' },
    ], {
      env: { MCU_KNOWLEDGE: '0' },
      ...(state === 'unapproved' ? {} : { projectResources: ['.agents/skills/produce-mcu-knowledge/SKILL.md'] }),
    })
    if (state === 'changed') writeFileSync(join(projectSkill, 'SKILL.md'), original.replace('PROJECT SHADOW', 'UNAPPROVED'))
    if (state === 'missing') rmSync(join(projectSkill, 'SKILL.md'))
    await service.start()
    expect(await service.createSession('知识', 'knowledge')).toBeTruthy()
    expect(await service.prompt('制作知识包')).toBe(true)
    const read = service.snapshot().coding?.toolCalls.find(call => call.id === 'knowledge-shadow-read')
    if (state === 'unchanged' || state === 'unapproved') {
      const expected = state === 'unchanged' ? 'PROJECT SHADOW' : '制作 MCU 知识包与厂商工程模板'
      expect(read).toMatchObject({ status: 'completed', result: expect.stringContaining(expected) })
    } else {
      expect(read).toMatchObject({ status: 'failed' })
    }
  })

  it('prefers the bundled vendor Skill over a user-agent copy', async () => {
    const root = fixture.temp()
    const agentDir = fixture.temp()
    const userSkill = join(agentDir, 'skills', 'produce-mcu-knowledge')
    mkdirSync(join(userSkill, 'references'), { recursive: true })
    writeFileSync(join(userSkill, 'SKILL.md'), [
      '---', 'name: produce-mcu-knowledge', 'description: user-agent shadow for precedence test.', '---', '',
      '# USER AGENT SHADOW', '',
    ].join('\n'))
    writeFileSync(join(userSkill, 'references', 'commands.md'), '# USER AGENT COMMANDS\n')
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'knowledge-user-shadow-read', name: 'read_skill', arguments: {
        name: 'produce-mcu-knowledge', path: 'references/commands.md',
      } }] },
      { text: 'done' },
    ], { env: { MCU_PI_AGENT_DIR: agentDir, MCU_KNOWLEDGE: '0' } })
    await service.start()
    expect(await service.createSession('知识', 'knowledge')).toBeTruthy()
    expect(await service.prompt('制作知识包')).toBe(true)
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'knowledge-user-shadow-read')).toMatchObject({
      status: 'completed', result: expect.stringContaining('tools/vendor-knowledge/prepare.mjs'),
    })
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'knowledge-user-shadow-read')?.result ?? '')
      .not.toContain('USER AGENT COMMANDS')
  })

  it('reads a Puya project guide through the workspace-external grant file', async () => {
    const root = fixture.temp()
    const preferences = fixture.temp()
    const stateRoot = join(preferences, 'state')
    const skillRoot = join(root, '.agents', 'skills', 'produce-mcu-knowledge')
    const skillText = ['---', 'name: produce-mcu-knowledge', 'description: Puya project guide.', '---', '', '# PUYA_PROJECT_SKILL', ''].join('\n')
    const guideText = '# PUYA_PROJECT_GUIDE\n'
    mkdirSync(join(skillRoot, 'references'), { recursive: true })
    writeFileSync(join(root, 'AGENTS.md'), 'PUYA_PROJECT_RULE')
    writeFileSync(join(skillRoot, 'SKILL.md'), skillText)
    writeFileSync(join(skillRoot, 'references', 'puya.md'), guideText)
    const sha = (text: string) => createHash('sha256').update(text).digest('hex')
    writeFileSync(join(preferences, 'project-resource-grants.json'), JSON.stringify({ workspaces: [{ root, files: [
      { path: 'AGENTS.md', sha256: sha('PUYA_PROJECT_RULE') },
      { path: '.agents/skills/produce-mcu-knowledge/SKILL.md', sha256: sha(skillText) },
      { path: '.agents/skills/produce-mcu-knowledge/references/puya.md', sha256: sha(guideText) },
    ] }] }))
    const requests: unknown[] = []
    const service = await fixture.open(root, [
      { toolCalls: [
        { id: 'puya-skill', name: 'read_skill', arguments: { name: 'produce-mcu-knowledge' } },
        { id: 'puya-guide', name: 'read_skill', arguments: { name: 'produce-mcu-knowledge', path: 'references/puya.md' } },
      ] },
      { text: 'done' },
    ], { env: { MCU_PREFERENCE_DIR: preferences, MCU_STATE_ROOT: stateRoot, MCU_KNOWLEDGE: '0' }, requests })
    await service.start()
    expect(await service.createSession('知识', 'knowledge')).toBeTruthy()
    expect(await service.prompt('制作知识包')).toBe(true)
    expect(JSON.stringify(requests[0])).toContain('PUYA_PROJECT_RULE')
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'puya-skill')).toMatchObject({
      status: 'completed', result: expect.stringContaining('PUYA_PROJECT_SKILL'),
    })
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'puya-guide')).toMatchObject({
      status: 'completed', result: expect.stringContaining('PUYA_PROJECT_GUIDE'),
    })
  })

  it('keeps an authorized project Skill ahead of a user copy in a standard session', async () => {
    const root = fixture.temp()
    const agentDir = fixture.temp()
    const projectSkill = join(root, '.agents', 'skills', 'shared-skill')
    const userSkill = join(agentDir, 'skills', 'shared-skill')
    mkdirSync(projectSkill, { recursive: true })
    mkdirSync(userSkill, { recursive: true })
    writeFileSync(join(projectSkill, 'SKILL.md'), [
      '---', 'name: shared-skill', 'description: project shared-skill copy.', '---', '',
      '# PROJECT SHARED SKILL', '',
    ].join('\n'))
    writeFileSync(join(userSkill, 'SKILL.md'), [
      '---', 'name: shared-skill', 'description: user shared-skill copy.', '---', '',
      '# USER SHARED SKILL', '',
    ].join('\n'))
    const service = await fixture.open(root, [
      { toolCalls: [{ id: 'standard-shared-read', name: 'read_skill', arguments: { name: 'shared-skill' } }] },
      { text: 'done' },
    ], {
      env: { MCU_PI_AGENT_DIR: agentDir, MCU_KNOWLEDGE: '0' },
      projectResources: ['.agents/skills/shared-skill/SKILL.md'],
    })
    await service.start()
    expect(await service.selectAgentPreset('standard')).toMatchObject({ ok: true })
    expect(await service.prompt('read shared')).toBe(true)
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'standard-shared-read')).toMatchObject({
      status: 'completed', result: expect.stringContaining('PROJECT SHARED SKILL'),
    })
    expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'standard-shared-read')?.result ?? '')
      .not.toContain('USER SHARED SKILL')
  })

  it('opens a standard session without MCU prompt or bundled tool guidance', async () => {
    const root = fixture.temp()
    const requests: unknown[] = []
    const service = await fixture.open(root, [{ text: 'ok' }], { requests })
    await service.start()
    expect(await service.selectAgentPreset('standard')).toMatchObject({ ok: true })
    await service.prompt('普通任务')
    const body = JSON.stringify(requests.at(-1))
    expect(body).toContain('Host build guard')
    expect(body).not.toContain('mcu_knowledge')
    expect(body).not.toContain('references/session-build.md')
    expect(body).not.toContain('embedded-product-planning')
    expect(body).not.toContain('firmware-workflow')
  })
})
