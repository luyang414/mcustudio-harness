import { existsSync, mkdirSync, readdirSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { sessionFileFor } from '../src/coding-session-catalog.js'
import { KnowledgeSkillStore } from '../src/knowledge/skill-store.js'
import { codingFixture } from './coding-fixture.js'

const fixture = codingFixture()
const pin = { skillId: 'kb-mcu-demo-test', version: '1.0.0', contentFingerprint: `sha256:${'1'.repeat(64)}` }
const nextPin = { ...pin, version: '2.0.0', contentFingerprint: `sha256:${'2'.repeat(64)}` }
const writeProject = (root: string, knowledgeSkills: readonly typeof pin[]) => writeFileSync(join(root, 'mcustudio.json'), JSON.stringify({
  schemaVersion: 1, hardware: { part: 'DEMO-1', packageName: 'LQFP48' }, knowledgeSkills,
}))

async function promptWithKnowledge() {
  const root = fixture.temp()
  const preference = fixture.temp()
  const store = new KnowledgeSkillStore({ root: join(preference, 'knowledge') })
  writeProject(root, [pin])
  const service = await fixture.open(root, undefined, { env: { MCU_PREFERENCE_DIR: preference } })
  await service.start()
  await service.prompt('原会话')
  const coding = service.snapshot().coding!
  const boundary = coding.messages.find(message => message.role === 'assistant')!.sourceId!
  const state = join(root, '.mcu-desktop')
  return { root, preference, store, service, coding, boundary, state }
}

describe('knowledge reference lifecycle', () => {
  it('writes pending before the fork log and sidecar, then confirms the source snapshot', async () => {
    const { root, store, service, coding, boundary, state } = await promptWithKnowledge()
    writeProject(root, [nextPin])
    const bindings = join(state, 'config', 'knowledge-bindings')
    const original = KnowledgeSkillStore.prototype.upsertReference
    const writes: unknown[] = []
    const spy = vi.spyOn(KnowledgeSkillStore.prototype, 'upsertReference').mockImplementation(function (this: KnowledgeSkillStore, input) {
      if (input.kind === 'session' && input.target !== sessionFileFor(join(state, 'agent'), coding.sessionId)) {
        writes.push([input.status, existsSync(input.target), readdirSync(bindings).length, input.pins])
      }
      return original.call(this, input)
    })
    try {
      const forkId = await service.forkSession(boundary)
      expect(forkId).toBeTruthy()
      expect(writes.slice(0, 2)).toEqual([['pending', false, 1, [pin]], ['confirmed', true, 2, [pin]]])
      expect(store.references()).toContainEqual(expect.objectContaining({
        kind: 'session', target: sessionFileFor(join(state, 'agent'), forkId!), status: 'confirmed', pins: [pin],
      }))
      expect(await service.switchSession(coding.sessionId)).toBe(true)
      expect(service.snapshot().coding!.messages).toEqual(coding.messages)
    } finally { spy.mockRestore() }
  })

  it('leaves the active session and durable files intact when fork confirmation fails', async () => {
    const { store, service, coding, boundary, state } = await promptWithKnowledge()
    const bindings = join(state, 'config', 'knowledge-bindings')
    const logs = join(state, 'agent', 'sessions')
    const original = KnowledgeSkillStore.prototype.upsertReference
    const spy = vi.spyOn(KnowledgeSkillStore.prototype, 'upsertReference').mockImplementation(function (this: KnowledgeSkillStore, input) {
      if (input.kind === 'session' && input.target !== sessionFileFor(join(state, 'agent'), coding.sessionId)
        && input.status === 'confirmed') throw new Error('confirm failed')
      return original.call(this, input)
    })
    try {
      expect(await service.forkSession(boundary)).toBeUndefined()
      expect(service.snapshot().coding!.sessionId).toBe(coding.sessionId)
      expect(service.snapshot().coding!.sessions).toEqual(coding.sessions)
      expect(readdirSync(bindings)).toHaveLength(1)
      expect(readdirSync(logs)).toHaveLength(1)
      expect(store.references().filter(row => row.kind === 'session')).toHaveLength(1)
    } finally { spy.mockRestore() }
  })

  it('reconciles an inactive saved session on Host restart and keeps the missing pending reference', async () => {
    const { root, preference, store, service, coding, state } = await promptWithKnowledge()
    const firstTarget = sessionFileFor(join(state, 'agent'), coding.sessionId)
    expect(await service.createSession('当前会话')).toBeTruthy()
    const currentId = service.snapshot().coding!.sessionId
    const currentTarget = sessionFileFor(join(state, 'agent'), currentId)
    expect(existsSync(currentTarget)).toBe(false)
    const missingTarget = sessionFileFor(join(state, 'agent'), 'missing')
    store.upsertReference({ kind: 'session', target: firstTarget, status: 'pending', pins: [pin] })
    store.upsertReference({ kind: 'session', target: currentTarget, status: 'pending', pins: [pin] })
    store.upsertReference({ kind: 'session', target: missingTarget, status: 'pending', pins: [pin] })
    await service.dispose()
    const restarted = await fixture.open(root, undefined, { sessionId: currentId, env: { MCU_PREFERENCE_DIR: preference } })
    await restarted.start()
    expect(store.references()).toEqual(expect.arrayContaining([
      expect.objectContaining({ target: firstTarget, status: 'confirmed', pins: [pin] }),
      expect.objectContaining({ target: currentTarget, status: 'confirmed', pins: [pin] }),
      expect.objectContaining({ target: missingTarget, status: 'pending', pins: [pin] }),
    ]))
  })

  it('reconciles the last durable project lock while retaining missing and malformed sources', async () => {
    const projectReferences = await import('../src/knowledge/project-references.js')
    const store = new KnowledgeSkillStore({ root: fixture.temp() })
    const project = fixture.temp()
    const target = join(project, 'mcustudio.json')
    const pending = store.upsertReference({ kind: 'project', target, status: 'pending', pins: [pin, nextPin] })
    projectReferences.registeredProjectKnowledgeReferences(store)
    expect(store.references()).toEqual([pending])
    writeFileSync(target, '{broken')
    projectReferences.registeredProjectKnowledgeReferences(store)
    expect(store.references()).toEqual([pending])
    writeProject(project, [nextPin])
    projectReferences.registeredProjectKnowledgeReferences(store)
    expect(store.references()).toMatchObject([{ opId: pending.opId, status: 'confirmed', pins: [nextPin] }])
    writeProject(project, [])
    projectReferences.registeredProjectKnowledgeReferences(store)
    expect(store.references()).toEqual([])
  })

  it('keeps both versions pending if a project update fails after the config write', async () => {
    const { registeredProjectKnowledgeReferences } = await import('../src/knowledge/project-references.js')
    const store = new KnowledgeSkillStore({ root: fixture.temp() })
    const project = fixture.temp()
    const target = join(project, 'mcustudio.json')
    writeProject(project, [pin])
    expect(() => store.updateProjectReference(target, () => ({
      previous: [pin],
      next: [nextPin],
      save() {
        expect(store.references()).toMatchObject([{ status: 'pending', pins: [pin, nextPin] }])
        writeProject(project, [nextPin])
        throw new Error('interrupted after save')
      },
    }))).toThrow('interrupted after save')
    expect(store.references()).toMatchObject([{ status: 'pending', pins: [pin, nextPin] }])
    registeredProjectKnowledgeReferences(store)
    expect(store.references()).toMatchObject([{ status: 'confirmed', pins: [nextPin] }])
  })

  it('requires the same offline registration at confirmation and retains the session reference', async () => {
    const projectReferences = await import('../src/knowledge/project-references.js')
    const store = new KnowledgeSkillStore({ root: fixture.temp() })
    const project = fixture.temp()
    const offline = join(project, 'offline')
    const target = join(offline, 'mcustudio.json')
    const row = store.upsertReference({ kind: 'project', target, status: 'pending', pins: [pin] })
    const session = store.upsertReference({ kind: 'session', target: join(project, 'session.jsonl'), status: 'pending', pins: [pin] })
    expect(projectReferences.offlineProjectKnowledgeReferences(store)).toMatchObject([{ opId: row.opId, projectRoot: offline }])
    expect(projectReferences.forgetOfflineProjectKnowledgeReference(store, session.opId)).toBe(false)
    const expected = projectReferences.offlineProjectKnowledgeReferences(store)[0]!
    store.upsertReference({ kind: 'project', target, status: 'confirmed', pins: [nextPin] })
    expect(projectReferences.forgetOfflineProjectKnowledgeReference(store, row.opId, expected)).toBe(false)
    mkdirSync(offline)
    expect(projectReferences.forgetOfflineProjectKnowledgeReference(store, row.opId)).toBe(false)
    rmdirSync(offline)
    expect(projectReferences.forgetOfflineProjectKnowledgeReference(store, row.opId)).toBe(true)
    expect(store.references()).toEqual([session])
  })
})
