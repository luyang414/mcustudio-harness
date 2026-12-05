import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'

type Entry = Record<string, unknown> & {
  id?: string
  sourceRepo?: string
  sourceCommit?: string
  sourcePath?: unknown
  targetPath?: unknown
  kind?: string
  status?: string
}

const allowedKinds = new Set(['direct-reuse', 'port', 'design-reference', 'style-asset', 'build-script'])
const allowedStatuses = new Set(['planned', 'ported', 'verified'])
const errors: string[] = []
const data = JSON.parse(readFileSync('vendor-provenance.json', 'utf8')) as { entries?: Entry[] }
const entries = data.entries ?? []

if (!Array.isArray(entries) || entries.length === 0) errors.push('entries must be a non-empty array')
const ids = new Set<string>()

for (const [index, entry] of entries.entries()) {
  const where = entry.id ?? `entries[${index}]`
  if (!entry.id || ids.has(entry.id)) errors.push(`${where}: missing or duplicate id`)
  else ids.add(entry.id)
  for (const field of ['sourceRepo', 'sourceCommit', 'kind', 'status'] as const) {
    if (typeof entry[field] !== 'string' || entry[field].length === 0) errors.push(`${where}: missing ${field}`)
  }
  if (!Array.isArray(entry.sourcePath) || entry.sourcePath.length === 0) errors.push(`${where}: sourcePath must be a non-empty array`)
  if (!Array.isArray(entry.targetPath) || entry.targetPath.length === 0) errors.push(`${where}: targetPath must be a non-empty array`)
  if (Array.isArray(entry.targetPath)) {
    for (const target of entry.targetPath) {
      if (typeof target !== 'string' || /[<*>]/.test(target)) continue
      if (!existsSync(target)) { errors.push(`${where}: missing target ${target}`); continue }
      // Locally written Host glue and E2E files share ledger entries with the source port.
      if (entry.kind === 'port' && target.startsWith('apps/desktop/renderer/src/components/') && /\.(ts|tsx|css)$/.test(target)) {
        const source = readFileSync(target, 'utf8')
        if (!source.includes(`sourceCommit: ${entry.sourceCommit}`) || !source.includes('sourcePath:') || !source.includes('Copyright (c) 2026 DeepSeek')) {
          errors.push(`${where}: missing source attribution ${target}`)
        }
      }
    }
  }
  if (typeof entry.kind === 'string' && !allowedKinds.has(entry.kind)) errors.push(`${where}: invalid kind ${entry.kind}`)
  if (typeof entry.status === 'string' && !allowedStatuses.has(entry.status)) errors.push(`${where}: invalid status ${entry.status}`)
  if ((entry.status === 'ported' || entry.status === 'verified') && (!entry.worktreeDiff || !entry.changeSummary || !entry.license || !entry.maintainer || !entry.verification || !entry.date)) {
    errors.push(`${where}: ported/verified entry missing provenance fields`)
  }
}

const notices = readFileSync('THIRD_PARTY_NOTICES.md', 'utf8')
if (!notices.includes('MIT License') || !notices.includes('Copyright (c) 2026 DeepSeek') || !notices.includes('THE SOFTWARE IS PROVIDED "AS IS"')) errors.push('missing DSH MIT notice')
if (!readFileSync('apps/desktop/renderer/src/styles/vendor/Montserrat-OFL.txt', 'utf8').includes('SIL OPEN FONT LICENSE')) errors.push('missing font OFL notice')

const skillRoot = 'apps/agent-host/resources/embeddedskills/'
const inventory = JSON.parse(readFileSync('scripts/embeddedskills-files.json', 'utf8')) as {
  upstreamCommit: string
  files: Record<string, { sha256: string; origin: 'upstream' | 'adapted' | 'local' }>
}
if (entries.find(entry => entry.id === 'EMBEDDEDSKILLS-002')?.sourceCommit !== inventory.upstreamCommit) {
  errors.push('embeddedskills file inventory has a different source commit')
}
const keilDiscovery = inventory.files['keil/scripts/tool_discovery.py']?.sha256
const workflowDiscovery = inventory.files['firmware-workflow/scripts/tool_discovery.py']?.sha256
if (!keilDiscovery || keilDiscovery !== workflowDiscovery) {
  errors.push('Keil and firmware-workflow must ship identical tool_discovery.py copies')
}
const jlinkConnection = inventory.files['jlink/scripts/jlink_connection.py']?.sha256
const workflowConnection = inventory.files['firmware-workflow/scripts/jlink_connection.py']?.sha256
if (!jlinkConnection || jlinkConnection !== workflowConnection) {
  errors.push('J-Link and firmware-workflow must ship identical jlink_connection.py copies')
}
for (const [path, file] of Object.entries(inventory.files)) {
  try {
    const bytes = readFileSync(skillRoot + path)
    const content = path.endsWith('.png') ? bytes : bytes.toString('utf8').replaceAll('\r\n', '\n')
    if (createHash('sha256').update(content).digest('hex') !== file.sha256) errors.push(`embeddedskills digest mismatch: ${path}`)
  } catch {
    errors.push(`embeddedskills file missing: ${path}`)
  }
}
const skillFiles = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', skillRoot], { encoding: 'utf8' })
if (skillFiles.status !== 0) errors.push('unable to enumerate embeddedskills source files')
else for (const path of new Set(skillFiles.stdout.split('\0').filter(Boolean))) {
  if (!Object.hasOwn(inventory.files, path.slice(skillRoot.length))) errors.push(`embeddedskills file missing from provenance inventory: ${path}`)
}

if (errors.length > 0) {
  console.error('vendor provenance verification failed:')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}

const render = spawnSync(
  process.execPath,
  ['node_modules/tsx/dist/cli.mjs', 'scripts/render-vendor-provenance.ts', '--check'],
  { stdio: 'inherit' },
)
if (render.status !== 0) process.exit(render.status ?? 1)
console.log(`vendor provenance verification passed (${entries.length} entries)`)
