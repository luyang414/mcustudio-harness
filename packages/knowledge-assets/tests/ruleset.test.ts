import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { KnowledgeAssetStore, contentDigest, createKnowledgeRelease, type JsonValue } from '@agent-desktop/knowledge-assets'
import { buildSyntheticRuleset, rewriteDocument, syntheticConfirmation } from '@agent-desktop/knowledge-assets/testing'
import { cleanupTemps, counterInstalls, FIXED_NOW, temp } from './helpers.ts'

const RULESET_FORMAT = 'mcu-kb-ruleset/0.1'

afterEach(() => {
  cleanupTemps()
})

function storeAt(root: string): KnowledgeAssetStore {
  return KnowledgeAssetStore.open({ root, now: FIXED_NOW, installId: counterInstalls(), validateDataSchema: false })
}

function readRuleset(directory: string): Record<string, JsonValue> {
  return JSON.parse(readFileSync(join(directory, 'ruleset.json'), 'utf8')) as Record<string, JsonValue>
}

/** Keep the rule set self-consistent after a deliberate mutation. */
function refreshRulesetFingerprint(document: Record<string, JsonValue>): void {
  const content = { ...document }
  delete content['content_fingerprint']
  document['content_fingerprint'] = contentDigest(content)
}

async function installRuleset(directory: string) {
  const root = temp('kb-root-')
  const store = storeAt(root)
  const plan = await store.preflightImport({ kind: 'ruleset', sourceDirectory: directory })
  const receipt = await store.commitImport({
    candidate_id: plan.candidate_id,
    plan_digest: plan.plan_digest,
    confirmation: syntheticConfirmation(),
  })
  return { store, plan, receipt }
}

describe('rule set import', () => {
  it('accepts a 0.5-shaped rule set with implementation_registry_ref and no format_version', async () => {
    const workspace = temp('kb-src-')
    const directory = join(workspace, 'ruleset')
    const built = buildSyntheticRuleset(directory, { includeFormatVersion: false })
    const raw = readRuleset(directory)
    expect(raw['format_version']).toBeUndefined()
    expect(raw['implementation_registry']).toBeUndefined()
    expect(raw['implementation_registry_ref']).toMatchObject({
      id: 'mcu-kb-assessment-python',
      version: '0.1.0',
      content_fingerprint: expect.stringMatching(/^sha256:[a-f0-9]{64}$/u),
    })

    const { store, plan, receipt } = await installRuleset(directory)
    expect(plan.action).toBe('install')
    expect(plan.issues).toEqual([])
    expect(receipt.status).toBe('installed')
    const record = receipt.record!
    expect(record.kind).toBe('ruleset')
    expect(record.format_version).toBe(RULESET_FORMAT)
    expect(record.dependencies).toEqual([])
    expect(record.content_fingerprint).toBe(built.ref.content_fingerprint)
    // Fingerprint is the digest of the document minus content_fingerprint only.
    expect(contentDigest(Object.fromEntries(Object.entries(raw).filter(([key]) => key !== 'content_fingerprint'))))
      .toBe(built.ref.content_fingerprint)
    expect(store.verifyAsset(built.ref).status).toBe('ok')

    const release = createKnowledgeRelease({
      hardware: { id: 'puya.demo', version: '1.0.0', content_fingerprint: `sha256:${'a'.repeat(64)}` },
      ruleset: built.ref,
      createdAt: '2026-11-20T00:00:00.000Z',
    })
    const resolved = store.resolveRelease(release)
    expect(resolved.ruleset.status).toBe('ok')
    if (resolved.ruleset.status === 'ok') expect(resolved.ruleset.record.kind).toBe('ruleset')
  })

  it('rejects a rule set without implementation_registry_ref or with a malformed reference', async () => {
    const workspace = temp('kb-src-')

    const missing = join(workspace, 'missing-ref')
    buildSyntheticRuleset(missing)
    rewriteDocument(missing, 'ruleset.json', (document) => {
      delete document['implementation_registry_ref']
      refreshRulesetFingerprint(document)
    })
    const missingPlan = await storeAt(temp('kb-root-')).preflightImport({ kind: 'ruleset', sourceDirectory: missing })
    expect(missingPlan.action).toBe('rejected')
    // A missing required field is a manifest defect; a bad triple is an invalid ref.
    expect(missingPlan.issues.map(issue => issue.code)).toContain('invalid_manifest')

    const malformed = join(workspace, 'malformed-ref')
    buildSyntheticRuleset(malformed)
    rewriteDocument(malformed, 'ruleset.json', (document) => {
      const ref = document['implementation_registry_ref'] as Record<string, JsonValue>
      ref['content_fingerprint'] = 'sha256:not-a-fingerprint'
      refreshRulesetFingerprint(document)
    })
    const malformedPlan = await storeAt(temp('kb-root-')).preflightImport({ kind: 'ruleset', sourceDirectory: malformed })
    expect(malformedPlan.action).toBe('rejected')
    expect(malformedPlan.issues.map(issue => issue.code)).toContain('invalid_ref')

    // A shape-valid but different registry triple is accepted: the registry is not
    // an install dependency, so the executor resolves it at assessment time.
    const otherRegistry = join(workspace, 'other-registry')
    buildSyntheticRuleset(otherRegistry, {
      implementationRegistry: { id: 'other-registry', version: '9.9.9', content_fingerprint: `sha256:${'b'.repeat(64)}` },
    })
    const otherPlan = await storeAt(temp('kb-root-')).preflightImport({ kind: 'ruleset', sourceDirectory: otherRegistry })
    expect(otherPlan.action).toBe('install')
    expect(otherPlan.record?.dependencies).toEqual([])
  })

  it('keeps the rule set fingerprint independent from registry resolution', async () => {
    const workspace = temp('kb-src-')
    const directory = join(workspace, 'ruleset')
    buildSyntheticRuleset(directory)
    rewriteDocument(directory, 'ruleset.json', (document) => {
      const ref = document['implementation_registry_ref'] as Record<string, JsonValue>
      ref['version'] = '2.0.0'
      refreshRulesetFingerprint(document)
    })
    const raw = readRuleset(directory)
    const expected = contentDigest(Object.fromEntries(Object.entries(raw).filter(([key]) => key !== 'content_fingerprint')))
    const { plan, receipt } = await installRuleset(directory)
    expect(plan.action).toBe('install')
    expect(receipt.record?.content_fingerprint).toBe(expected)
    expect(receipt.record?.content_fingerprint).toBe(raw['content_fingerprint'])
  })

  it('still rejects a forged rule set content fingerprint', async () => {
    const workspace = temp('kb-src-')
    const directory = join(workspace, 'forged')
    buildSyntheticRuleset(directory)
    rewriteDocument(directory, 'ruleset.json', (document) => {
      document['extra'] = { tampered: true }
    })
    const plan = await storeAt(temp('kb-root-')).preflightImport({ kind: 'ruleset', sourceDirectory: directory })
    expect(plan.action).toBe('rejected')
    expect(plan.issues.map(issue => issue.code)).toContain('content_fingerprint_mismatch')
  })
})
