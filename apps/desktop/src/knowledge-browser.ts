import { join, resolve } from 'node:path'
import { KnowledgeAssetStore, assertAssetRef, decodePackageText, parseStrictJsonBytes } from '@agent-desktop/knowledge-assets'
import { optionalAbsolutePath } from '@agent-desktop/agent-host/path-safety'
import type { AssetRecord, ImportPlan } from '@agent-desktop/knowledge-assets'
import type { KnowledgeDocument, KnowledgeEvidence, KnowledgeImport, KnowledgePackage } from './knowledge-browser-contract.js'

const MAX_DOCUMENT_BYTES = 8 * 1024 * 1024

export function openKnowledgeBrowserStore(userData: string, env: NodeJS.ProcessEnv): KnowledgeAssetStore {
  let override: string | undefined
  try {
    override = optionalAbsolutePath('MCU_KNOWLEDGE_ROOT', env['MCU_KNOWLEDGE_ROOT'])
  } catch {
    // Match Host knowledge settings: an invalid relative override falls back to user data.
    override = undefined
  }
  const root = override === undefined ? join(userData, 'knowledge', 'assets') : resolve(override)
  return KnowledgeAssetStore.open({ root })
}

export function listKnowledgePackages(store: KnowledgeAssetStore): readonly KnowledgePackage[] {
  return store.list('hardware').map(({ id, version, content_fingerprint, package: descriptor, sections, evidence_file, notice, distribution }) => ({
    id, version, content_fingerprint, distribution,
    ...(descriptor === undefined ? {} : { package: descriptor }),
    ...(sections === undefined ? {} : { sections: sections.flatMap(section => {
      const { kind, id, files, coverage } = section
      return kind === 'system' || kind === 'peripheral' ? [{ kind, id, files, coverage }] : []
    }) }),
    ...(evidence_file === undefined ? {} : { evidence_file }),
    ...(notice === undefined ? {} : { notice }),
  }))
}

export function readKnowledgeDocument(store: KnowledgeAssetStore, input: unknown, document: unknown): KnowledgeDocument {
  const ref = assertAssetRef(input, 'package')
  if (typeof document !== 'string' || document.length > 512) throw new Error('无效的知识包文档')
  const record = store.get(ref, 'hardware')
  if (record === undefined) throw new Error('所选版本已不可用，请刷新知识包列表')
  const declared = document === record.evidence_file || document === record.notice
    || record.sections?.some(section => section.files.includes(document))
  if (!declared) throw new Error('文档未登记在知识包中')
  const result = store.readManagedFile(ref, document, { kind: 'hardware', maxBytes: MAX_DOCUMENT_BYTES })
  if (result.status === 'error') throw new Error(result.message)
  return document.endsWith('.json')
    ? { format: 'json', data: parseStrictJsonBytes(result.bytes, document).value }
    : { format: 'text', text: decodePackageText(result.bytes, document) }
}

export function readKnowledgeEvidence(store: KnowledgeAssetStore, input: unknown, id: unknown): KnowledgeEvidence {
  const ref = assertAssetRef(input, 'package')
  if (typeof id !== 'string' || id.length === 0 || id.length > 160) throw new Error('无效的证据编号')
  const result = store.readEvidence(ref, id)
  if (result.status === 'error') throw new Error(result.message)
  return { evidence: result.evidence, source: result.source, original: result.original }
}

function importIssues(plan: Pick<ImportPlan, 'issues'>, fallback: string): string {
  return plan.issues.slice(0, 6).map(issue => issue.message).join('\n') || fallback
}

export async function importKnowledgePackage(
  store: KnowledgeAssetStore,
  directory: string,
  confirm: (plan: ImportPlan, record: AssetRecord) => Promise<boolean>,
): Promise<KnowledgeImport> {
  const plan = await store.preflightImport({ kind: 'hardware', sourceDirectory: directory })
  if (plan.action === 'rejected' || plan.action === 'conflict' || plan.ref === null || plan.record === null) {
    throw new Error(importIssues(plan, '知识包预检失败'))
  }
  let committed = false
  try {
    if (!await confirm(plan, plan.record)) return { status: 'cancelled' }
    const receipt = await store.commitImport({
      candidate_id: plan.candidate_id,
      plan_digest: plan.plan_digest,
      confirmation: { confirmed: true, confirmed_at: new Date().toISOString(), confirmed_by: 'desktop' },
    })
    if (receipt.status !== 'installed' && receipt.status !== 'reused') {
      throw new Error(importIssues(receipt, '知识包发布失败'))
    }
    committed = true
    return { status: receipt.status, ref: plan.ref }
  } finally {
    if (!committed) store.cancelImport(plan.candidate_id)
  }
}
