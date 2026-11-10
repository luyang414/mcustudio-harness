import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

type Manifest = { files?: string[] }
const manifest = JSON.parse(readFileSync('docs/requirements/public-manifest.json', 'utf8')) as Manifest
const files = manifest.files ?? []
const requiredPublicFiles = [
  'AGENTS.md',
  'docs/AGENTS.md',
  'docs/README.md',
  'docs/architecture.md',
  'docs/development.md',
  'docs/testing.md',
  'docs/security.md',
  'docs/glossary.md',
  'docs/requirements/README.md',
]
const errors: string[] = []
const privatePrefixes = ['docs/requirements/archive/', '深入Agent/', '.workbuddy/', '.idea/']

for (const required of requiredPublicFiles) {
  if (!files.includes(required)) errors.push(`${required}: required public file is missing from public-manifest`)
}


for (const file of files) {
  const normalized = file.split('\\').join('/')
  if (privatePrefixes.some((prefix) => normalized.startsWith(prefix)) || /\.(pdf|epub)$/i.test(normalized)) {
    errors.push(`${file}: private path must not be in public-manifest`)
    continue
  }
  if (!existsSync(file)) {
    errors.push(`${file}: listed in public-manifest but missing`)
    continue
  }
  const text = readFileSync(file, 'utf8')
  if (file === 'AGENTS.md') {
    const lines = text.split(/\r?\n/).length
    if (lines > 150) errors.push(`AGENTS.md: ${lines} lines, exceeds 150`)
  }
  const linkPattern = /\[[^\]]*\]\(([^)]+)\)/g
  for (const match of text.matchAll(linkPattern)) {
    const raw = match[1]?.trim().replace(/^<|>$/g, '')
    if (!raw || raw.startsWith('#') || /^(https?:|mailto:)/.test(raw)) continue
    const target = resolve(dirname(file), raw.split('#')[0] ?? '')
    if (!existsSync(target)) errors.push(`${file}: broken relative link ${raw}`)
    else if (statSync(target).isDirectory() && !existsSync(resolve(target, 'README.md'))) {
      errors.push(`${file}: linked directory has no README: ${raw}`)
    }
  }
}

if (errors.length > 0) {
  console.error('documentation verification failed:')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}
console.log(`documentation verification passed (${files.length} public files)`)
