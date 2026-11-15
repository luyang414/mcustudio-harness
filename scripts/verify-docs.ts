import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'

type Manifest = { files?: string[] }
const manifest = JSON.parse(readFileSync('docs/public-manifest.json', 'utf8')) as Manifest
const files = manifest.files ?? []
const requiredPublicFiles = [
  'README.md', 'AGENTS.md', 'docs/product.md', 'docs/engineering.md', 'docs/public-manifest.json',
]
const errors: string[] = []
const privatePrefixes = ['docs/requirements/archive/', '深入Agent/', '.workbuddy/', '.idea/', '.mcu-desktop/', '.dsh-reference/', 'node_modules/']
const root = realpathSync('.')
const permitted = (path: string): boolean => {
  const rel = relative(root, path).replaceAll('\\', '/').toLowerCase()
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('../')
    && !privatePrefixes.some(prefix => `${rel}/`.startsWith(prefix.toLowerCase()))
    && !/(^|\/)(\.mcu-desktop|\.idea|\.workbuddy|node_modules)(\/|$)/.test(rel)
    && !/(^|\/)\.env[^/]*(\/|$)/.test(rel) && !/\.(pdf|epub)$/i.test(rel)
}
const anchors = (text: string): Set<string> => {
  const ids = new Set<string>()
  const counts = new Map<string, number>()
  const content = text.replace(/^```[^\n]*\n[\s\S]*?^```\s*$/gm, '')
  for (const match of content.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const id = match[1]!.toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu, '').replace(/\s/g, '-')
    const count = counts.get(id) ?? 0
    counts.set(id, count + 1)
    ids.add(count === 0 ? id : `${id}-${count}`)
  }
  return ids
}
const TOP_LEVEL_DOCS = ['product.md', 'engineering.md']
const RESEARCH_DIR = 'docs/research'
const RESEARCH_NAME = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*\.md$/u

if (new Set(files).size !== files.length) errors.push('duplicate public files')
for (const entry of readdirSync('docs', { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.md') && !TOP_LEVEL_DOCS.includes(entry.name)) {
    errors.push(`docs/${entry.name}: top-level docs may only be product.md or engineering.md; dated snapshots go to docs/research/`)
  }
}
if (existsSync(RESEARCH_DIR)) {
  for (const entry of readdirSync(RESEARCH_DIR, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue
    if (!RESEARCH_NAME.test(entry.name)) errors.push(`${RESEARCH_DIR}/${entry.name}: research docs must be named YYYY-MM-DD-<slug>.md`)
    if (!files.includes(`${RESEARCH_DIR}/${entry.name}`)) errors.push(`${RESEARCH_DIR}/${entry.name}: must be listed in public-manifest`)
  }
}

for (const required of requiredPublicFiles) {
  if (!files.includes(required)) errors.push(`${required}: required public file is missing from public-manifest`)
}


for (const file of files) {
  const normalized = file.split('\\').join('/')
  if (!permitted(resolve(file)) || relative(root, resolve(file)).replaceAll('\\', '/') !== normalized) {
    errors.push(`${file}: private or non-canonical path must not be in public-manifest`)
    continue
  }
  if (!existsSync(file) || !statSync(file).isFile()) {
    errors.push(`${file}: listed in public-manifest but missing`)
    continue
  }
  if (!permitted(realpathSync(file))) {
    errors.push(`${file}: public file resolves outside public boundary`)
    continue
  }
  if (!file.endsWith('.md')) continue
  const text = readFileSync(file, 'utf8')
  if (file === 'AGENTS.md') {
    const lines = text.split(/\r?\n/).length
    if (lines > 150) errors.push(`AGENTS.md: ${lines} lines, exceeds 150`)
  }
  const linkPattern = /\[[^\]]*\]\(([^)]+)\)/g
  for (const match of text.matchAll(linkPattern)) {
    const raw = match[1]?.trim().replace(/^<|>$/g, '')
    if (!raw || /^(https?:|mailto:)/.test(raw)) continue
    let decoded: string
    try { decoded = decodeURIComponent(raw) } catch { errors.push(`${file}: malformed link ${raw}`); continue }
    const [destination, fragment] = decoded.split('#')
    const target = destination ? resolve(dirname(file), destination) : resolve(file)
    if (!permitted(target)) { errors.push(`${file}: link crosses public boundary ${raw}`); continue }
    if (!existsSync(target)) { errors.push(`${file}: broken relative link ${raw}`); continue }
    if (!permitted(realpathSync(target))) { errors.push(`${file}: link resolves outside public boundary ${raw}`); continue }
    const document = statSync(target).isDirectory() ? resolve(target, 'README.md') : target
    if (!existsSync(document)) errors.push(`${file}: linked directory has no README: ${raw}`)
    else if (!permitted(realpathSync(document))) errors.push(`${file}: linked document resolves outside public boundary ${raw}`)
    else if (fragment && document.endsWith('.md') && !anchors(readFileSync(document, 'utf8')).has(fragment)) {
      errors.push(`${file}: broken anchor ${raw}`)
    }
  }
}

if (errors.length > 0) {
  console.error('documentation verification failed:')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}
console.log(`documentation verification passed (${files.length} public files)`)
