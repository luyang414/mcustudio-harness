import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'

const skipDirs = ['docs/requirements/archive/', '深入Agent/', '.workbuddy/', '.idea/']
const skipExtensions = /\.(png|jpg|jpeg|gif|webp|ico|woff2?|pdf|epub|zip)$/i

const tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { maxBuffer: 32 * 1024 * 1024 })
  .toString('utf8')
  .split('\0')
  .filter(Boolean)

const files = [...new Set(tracked)].filter((file) => {
  const normalized = file.split('\\').join('/')
  return existsSync(file) && !skipDirs.some((prefix) => normalized.startsWith(prefix)) && !skipExtensions.test(normalized)
})

function scan(batch: string[]): void {
  const result = spawnSync(
    process.execPath,
    ['node_modules/secretlint/bin/secretlint.js', '--no-glob', '--secretlintrc', '.secretlintrc.json', ...batch],
    { stdio: 'inherit' },
  )
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

// Keep path arguments below Windows' process command line limit, including quoting overhead.
let batch: string[] = []
let size = 0
for (const file of files) {
  const width = 2 * file.length + 3
  if (batch.length > 0 && size + width > 24_000) {
    scan(batch)
    batch = []
    size = 0
  }
  batch.push(file)
  size += width
}
if (batch.length > 0) scan(batch)
console.log(`secret scan passed (${files.length} working-tree files)`)
