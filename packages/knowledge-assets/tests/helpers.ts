import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { contentDigest, fingerprintInput, type JsonValue } from '../src/index.ts'

const roots: string[] = []

export function temp(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

export function cleanupTemps(): void {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // Windows may keep a handle on a just-closed staging directory.
    }
  }
}

export const FIXED_NOW = (): Date => new Date('2026-11-20T00:00:00.000Z')

export function counterInstalls(): () => string {
  let counter = 0
  return () => `install-${++counter}`
}

/** Recompute the manifest fingerprint after an intentional test mutation. */
export function refreshFingerprint(manifest: Record<string, JsonValue>): void {
  manifest['content_fingerprint'] = contentDigest(fingerprintInput(manifest))
}
