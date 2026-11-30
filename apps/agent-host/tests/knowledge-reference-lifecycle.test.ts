import { mkdirSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KnowledgeSkillStore } from '../src/knowledge/skill-store.js'
import { codingFixture } from './coding-fixture.js'

const fixture = codingFixture()
const pin = { skillId: 'kb-mcu-demo-test', version: '1.0.0', contentFingerprint: `sha256:${'1'.repeat(64)}` }
const nextPin = { ...pin, version: '2.0.0', contentFingerprint: `sha256:${'2'.repeat(64)}` }
const writeProject = (root: string, knowledgeSkills: readonly typeof pin[]) => writeFileSync(join(root, 'mcustudio.json'), JSON.stringify({
  schemaVersion: 1, hardware: { part: 'DEMO-1', packageName: 'LQFP48' }, knowledgeSkills,
}))

describe('knowledge reference lifecycle', () => {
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
