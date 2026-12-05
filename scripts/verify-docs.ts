import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'

type BudgetEntry = { maxCharacters?: number; maxLines?: number }
type Budgets = {
  schemaVersion?: number
  measure?: string
  files?: Record<string, BudgetEntry>
  patterns?: Array<BudgetEntry & { glob: string }>
}
type Manifest = { files?: string[] }

const manifest = JSON.parse(readFileSync('docs/public-manifest.json', 'utf8')) as Manifest
const files = manifest.files ?? []
const requiredPublicFiles = [
  'README.md', 'AGENTS.md', 'docs/AGENTS.md', 'docs/product.md', 'docs/engineering.md', 'docs/public-manifest.json',
]
const errors: string[] = []
const privatePrefixes = [
  'docs/requirements/', '深入Agent/', '.workbuddy/', '.idea/', '.mcu-desktop/', '.dsh-reference/',
  'node_modules/', '.agents/worktrees/', '.cache/dsh-reference/', '.cache/dsh-dev/', 'dist/dsh/',
]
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
const TOP_LEVEL_DOCS = new Set([
  'AGENTS.md', 'product.md', 'engineering.md', 'architecture.md', 'security.md', 'development.md', 'testing.md',
])
const DOC_DIRS = new Set(['research', 'subsystems', 'defensive-patterns', 'postmortem', 'superpowers'])
const PRIVATE_DOC_DIRS = new Set(['requirements'])
const RESEARCH_NAME = /^\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*\.md$/u
const POSTMORTEM_NAME = /^\d{4}-[a-z0-9][a-z0-9-]*\.md$/u
const RESEARCH_BANNER = /^> 状态：历史快照[^\n]*$/mu

const budgets = JSON.parse(readFileSync('scripts/doc-budgets.json', 'utf8')) as Budgets
if (budgets.measure !== 'unicode-code-points') errors.push('scripts/doc-budgets.json: measure must be unicode-code-points')
const validLimit = (value: number | undefined): boolean => Number.isInteger(value) && (value ?? 0) > 0
const validateBudget = (label: string, entry: BudgetEntry): void => {
  if (!validLimit(entry.maxCharacters) && !validLimit(entry.maxLines)) {
    errors.push(`${label}: budget must set a positive maxCharacters or maxLines`)
  }
}
for (const [file, entry] of Object.entries(budgets.files ?? {})) validateBudget(`scripts/doc-budgets.json: ${file}`, entry)
for (const entry of budgets.patterns ?? []) validateBudget(`scripts/doc-budgets.json: ${entry.glob}`, entry)
const budgetFor = (file: string): BudgetEntry | undefined => {
  const exact = budgets.files?.[file]
  if (exact) return exact
  for (const entry of budgets.patterns ?? []) {
    const pattern = entry.glob.replaceAll('/', '\\/').replaceAll('.', '\\.').replaceAll('*', '[^/]*')
    if (new RegExp(`^${pattern}$`).test(file)) return entry
  }
  return undefined
}
const unicodeLength = (text: string): number => [...text.replace(/\r\n/g, '\n')].length
const lineCount = (text: string): number => text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length
const listMarkdown = (dir: string): string[] => {
  if (!existsSync(dir)) return []
  const result: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = resolve(dir, entry.name)
    if (entry.isDirectory()) result.push(...listMarkdown(path))
    else if (entry.isFile() && entry.name.endsWith('.md')) result.push(path)
  }
  return result
}

if (new Set(files).size !== files.length) errors.push('duplicate public files')

for (const entry of readdirSync('docs', { withFileTypes: true })) {
  if (entry.isFile() && entry.name.endsWith('.md') && !TOP_LEVEL_DOCS.has(entry.name)) {
    errors.push(`docs/${entry.name}: top-level docs may only be ${[...TOP_LEVEL_DOCS].join(', ')}; dated snapshots go to docs/research/`)
  }
  if (entry.isDirectory() && !DOC_DIRS.has(entry.name) && !PRIVATE_DOC_DIRS.has(entry.name)) {
    errors.push(`docs/${entry.name}: unsupported documentation directory`)
  }
}

for (const path of listMarkdown('docs')) {
  const rel = relative(root, path).replaceAll('\\', '/')
  const parts = rel.split('/')
  const directory = parts[1] ?? ''
  if (PRIVATE_DOC_DIRS.has(directory)) continue
  if (parts.length === 2 && !TOP_LEVEL_DOCS.has(parts[1]!)) continue
  if (!files.includes(rel)) errors.push(`${rel}: must be listed in public-manifest`)
  if (directory === 'research') {
    if (parts.length !== 3) errors.push(`${rel}: research docs must be directly under docs/research`)
    else if (!RESEARCH_NAME.test(parts[2]!)) errors.push(`${rel}: research docs must be named YYYY-MM-DD-<slug>.md`)
    const text = readFileSync(path, 'utf8')
    if (!RESEARCH_BANNER.test(text.slice(0, 500))) errors.push(`${rel}: research docs need the standard historical snapshot banner`)
  }
  if (directory === 'postmortem') {
    if (parts.length !== 3) errors.push(`${rel}: postmortem docs must be directly under docs/postmortem`)
    else if (parts[2] !== 'README.md' && !POSTMORTEM_NAME.test(parts[2]!)) errors.push(`${rel}: postmortem docs must be named NNNN-<slug>.md`)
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
  if (file === 'AGENTS.md' && lineCount(text) > 150) errors.push(`AGENTS.md: ${lineCount(text)} lines, exceeds 150`)
  if (file === 'AGENTS.md' || (file.startsWith('docs/') && !file.startsWith('docs/research/'))) {
    const budget = budgetFor(file)
    if (!budget) errors.push(`${file}: missing entry in scripts/doc-budgets.json`)
    else {
      if (budget.maxCharacters !== undefined && unicodeLength(text) > budget.maxCharacters) {
        errors.push(`${file}: ${unicodeLength(text)} characters, exceeds ${budget.maxCharacters}`)
      }
      if (budget.maxLines !== undefined && lineCount(text) > budget.maxLines) {
        errors.push(`${file}: ${lineCount(text)} lines, exceeds ${budget.maxLines}`)
      }
    }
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
