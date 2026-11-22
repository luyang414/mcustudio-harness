import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { opencodeGoModel, opencodeGoPreferences } from '../../../packages/desktop-protocol/src/opencode-go.js'

/** Only the presence of the local Pi credential is checked; its value is never logged, persisted or committed. */
export function hasOpenCodeGoCredential(): boolean {
  try {
    const auth = JSON.parse(readFileSync(join(homedir(), '.pi', 'agent', 'auth.json'), 'utf8')) as Record<string, unknown>
    const entry = auth[opencodeGoModel.providerId]
    return typeof (entry as Record<string, unknown> | undefined)?.['key'] === 'string'
  } catch {
    return false
  }
}

/** Write the temporary Electron profile's model route and `high` effort; no credential is persisted. */
export function writeLiveModelPreferences(profile: string): void {
  mkdirSync(profile, { recursive: true })
  writeFileSync(join(profile, 'preferences.json'), `${JSON.stringify(opencodeGoPreferences(), null, 2)}\n`, 'utf8')
}
