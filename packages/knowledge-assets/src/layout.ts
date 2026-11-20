import type { AssetKind, AssetRecord, AssetRef } from './types.js'

/**
 * Managed layout below `<userData>/knowledge/` (接入规格 §2):
 *
 *   index.json                          visibility commit point
 *   hardware/<id>/<version>/...         manifest.json + declared files
 *   sdk-bindings/<id>/<version>/...     sdk-binding.json
 *   rulesets/<id>/<version>/...         ruleset.json
 *   .staging/<candidate-id>/...         preflight candidates, never visible
 */
export const KIND_DIRECTORIES: Readonly<Record<AssetKind, string>> = {
  hardware: 'hardware',
  'sdk-binding': 'sdk-bindings',
  ruleset: 'rulesets',
}

export const KIND_DOCUMENTS: Readonly<Record<AssetKind, string>> = {
  hardware: 'manifest.json',
  'sdk-binding': 'sdk-binding.json',
  ruleset: 'ruleset.json',
}

export const INDEX_FILENAME = 'index.json'
export const STAGING_DIRECTORY = '.staging'
export const STAGE_METADATA_FILENAME = 'stage.json'
export const STAGE_PAYLOAD_DIRECTORY = 'payload'
export const LOCK_FILENAME = '.index.lock'

export function locationFor(kind: AssetKind, id: string, version: string): string {
  return `${KIND_DIRECTORIES[kind]}/${id}/${version}`
}

export function locationOf(record: Pick<AssetRecord, 'kind' | 'id' | 'version'>): string {
  return locationFor(record.kind, record.id, record.version)
}

export function refOf(record: Pick<AssetRecord, 'id' | 'version' | 'content_fingerprint'>): AssetRef {
  return { id: record.id, version: record.version, content_fingerprint: record.content_fingerprint }
}

export function sameRef(left: AssetRef, right: AssetRef): boolean {
  return left.id === right.id && left.version === right.version && left.content_fingerprint === right.content_fingerprint
}

export function sameIdentity(left: Pick<AssetRef, 'id' | 'version'>, right: Pick<AssetRef, 'id' | 'version'>): boolean {
  return left.id === right.id && left.version === right.version
}

export function refKey(ref: AssetRef): string {
  return `${ref.id}@${ref.version}#${ref.content_fingerprint}`
}

export function identityKey(value: { id: string; version: string }): string {
  return `${value.id}@${value.version}`
}
