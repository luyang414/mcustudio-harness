import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(HERE, '..')
const skipDirs = ['docs/requirements/archive/', '深入Agent/', '.workbuddy/', '.idea/']
const skipExtensions = /\.(png|jpg|jpeg|gif|webp|ico|woff2?|pdf|epub|zip)$/i

const { values } = parseArgs({
  options: {
    paths: { type: 'string', multiple: true },
  },
  allowPositionals: false,
})

function collect(path: string): string[] {
  if (!existsSync(path)) throw new Error(`secret scan path does not exist: ${path}`)
  if (!statSync(path).isDirectory()) return [path]
  return readdirSync(path, { withFileTypes: true }).flatMap(entry => {
    const target = join(path, entry.name)
    return entry.isDirectory() ? collect(target) : entry.isFile() ? [target] : []
  })
}

const tracked = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { maxBuffer: 32 * 1024 * 1024 })
  .toString('utf8')
  .split('\0')
  .filter(Boolean)

const extra = (values.paths ?? []).flatMap(path => collect(resolve(path)))
const extraSet = new Set(extra)

const files = [...new Set([...tracked, ...extra])].filter((file) => {
  const normalized = file.split('\\').join('/')
  if (!existsSync(file)) return false
  if (!extraSet.has(file) && skipDirs.some((prefix) => normalized.startsWith(prefix))) return false
  return !skipExtensions.test(normalized)
})

function scan(batch: string[]): void {
  const result = spawnSync(
    process.execPath,
    [join(REPO_ROOT, 'node_modules/secretlint/bin/secretlint.js'), '--no-glob', '--secretlintrc', join(REPO_ROOT, '.secretlintrc.json'), ...batch],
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
