import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const root = '.agents/notes'
const lifecycle = new Set(['proposed', 'implemented', 'rejected', 'archived'])
const classes = new Set(['feature', 'bug-fix', 'simplification', 'architecture', 'process', 'testing'])
const filePattern = /^\d{4}-\d{2}-\d{2}-[a-z0-9-]+\.md$/
const errors: string[] = []

function walk(dir: string): string[] {
  const result: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) result.push(...walk(path))
    else if (name.endsWith('.md') && name !== 'README.md') result.push(path)
  }
  return result
}

for (const path of walk(root)) {
  const rel = relative(root, path).split('\\').join('/')
  const parts = rel.split('/')
  if (parts.length !== 3) {
    errors.push(`${rel}: expected {lifecycle}/{class}/{file}`)
    continue
  }
  const state = parts[0]
  const cls = parts[1]
  const filename = parts[2]
  if (!state || !cls || !filename) {
    errors.push(`${rel}: expected {lifecycle}/{class}/{file}`)
    continue
  }
  if (!lifecycle.has(state)) errors.push(`${rel}: invalid lifecycle ${state}`)
  if (!classes.has(cls)) errors.push(`${rel}: invalid class ${cls}`)
  if (!filePattern.test(filename)) errors.push(`${rel}: invalid filename`)

  const text = readFileSync(path, 'utf8')
  const lines = text.split(/\r?\n/)
  if (lines[0] !== '# Agent Note: ' + filename.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '').replace(/-/g, ' ')) {
    // Title text is human-owned; only require the prefix.
    if (!lines[0]?.startsWith('# Agent Note: ')) errors.push(`${rel}: missing '# Agent Note: ' title`)
  }
  if (lines[1] !== '') errors.push(`${rel}: line 2 must be blank`)
  const status = lines[2]
  if (!status?.startsWith('Status: ')) errors.push(`${rel}: missing Status line`)
  const expectedStatus = state === 'archived' ? 'implemented' : state
  if (status && !status.startsWith(`Status: ${expectedStatus}`)) errors.push(`${rel}: Status does not match ${expectedStatus}`)
  if (state === 'rejected' && !/^Status: rejected\s+[—-]\s+\S+/.test(status ?? '')) {
    errors.push(`${rel}: rejected note must carry a non-empty reason after "Status: rejected —"`)
  }

  const has = (heading: string) => lines.some((line) => line === heading)
  if (!has('## Problem')) errors.push(`${rel}: missing ## Problem`)
  if (!has('## Alternatives considered')) errors.push(`${rel}: missing ## Alternatives considered`)
  if (state === 'implemented' || state === 'archived') {
    if (!has('## Decision')) errors.push(`${rel}: ${state} note missing ## Decision`)
    if (!has('## Consequences')) errors.push(`${rel}: ${state} note missing ## Consequences`)
    for (const forbidden of ['## Proposal', '## Plan', '## Acceptance criteria']) {
      if (has(forbidden)) errors.push(`${rel}: ${state} note contains ${forbidden}`)
    }
  }
  if (state === 'proposed') {
    if (!has('## Proposal')) errors.push(`${rel}: proposed note missing ## Proposal`)
    if (!has('## Acceptance criteria')) errors.push(`${rel}: proposed note missing ## Acceptance criteria`)
  }
}

if (errors.length > 0) {
  console.error('agent-note verification failed:')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}

console.log('agent-note verification passed')
