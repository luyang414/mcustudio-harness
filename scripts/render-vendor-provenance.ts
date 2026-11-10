import { readFileSync, writeFileSync } from 'node:fs'

type Entry = {
  id: string
  sourceRepo: string
  sourceCommit: string
  worktreeDiff?: string
  sourcePath: string[]
  targetPath: string[]
  kind: string
  changeSummary?: string
  license?: string
  maintainer?: string
  verification?: string
  date?: string
  status: string
}

const manifestPath = 'vendor-provenance.json'
const markdownPath = 'vendor-provenance.md'
const data = JSON.parse(readFileSync(manifestPath, 'utf8')) as { entries: Entry[] }

const escape = (value: string): string => value.replace(/\|/g, '\\|')
const list = (value: string[]): string => value.map(escape).join('<br>')
const optional = (value: string | undefined): string => escape(value ?? '')

const header = '| id | sourceRepo | sourceCommit | worktreeDiff | sourcePath | targetPath | kind | changeSummary | license | maintainer | verification | date | status |'
const separator = '|---|---|---|---|---|---|---|---|---|---|---|---|---|'
const rows = data.entries.map((entry) =>
  `| ${[
    entry.id,
    entry.sourceRepo,
    entry.sourceCommit,
    entry.worktreeDiff ?? '',
    list(entry.sourcePath),
    list(entry.targetPath),
    entry.kind,
    optional(entry.changeSummary),
    optional(entry.license),
    optional(entry.maintainer),
    optional(entry.verification),
    optional(entry.date),
    entry.status,
  ].map(escape).join(' | ')} |`,
)
const table = [header, separator, ...rows].join('\n')

const markdown = readFileSync(markdownPath, 'utf8')
const pattern = /<!-- vendor-entries:start -->[\s\S]*?<!-- vendor-entries:end -->/
if (!pattern.test(markdown)) {
  console.error('vendor-provenance.md: missing vendor-entries markers')
  process.exit(1)
}
const next = markdown.replace(pattern, `<!-- vendor-entries:start -->\n${table}\n<!-- vendor-entries:end -->`)

if (process.argv.includes('--write')) {
  writeFileSync(markdownPath, next)
  console.log(`rendered ${data.entries.length} vendor entries`)
} else {
  if (next !== markdown) {
    console.error('vendor-provenance.md: entries block is stale; run pnpm vendor:render')
    process.exit(1)
  }
  console.log(`vendor entries render check passed (${data.entries.length} entries)`)
}
