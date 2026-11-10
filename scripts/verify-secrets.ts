import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const skipDirs = new Set(['.git', 'node_modules', 'dist', 'lib', 'coverage', 'docs/requirements/archive', '深入Agent', '.workbuddy', '.idea'])
const patterns: Array<[string, RegExp]> = [
  ['OpenAI-style key', /sk-[A-Za-z0-9_-]{20,}/g],
  ['AWS access key', /AKIA[0-9A-Z]{16}/g],
  ['GitHub token', /gh[pousr]_[A-Za-z0-9]{20,}/g],
  ['Slack token', /xox[baprs]-[A-Za-z0-9-]{10,}/g],
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g],
]
const errors: string[] = []

function walk(dir: string): string[] {
  const result: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const normalized = path.split('\\').join('/')
    if (skipDirs.has(normalized) || skipDirs.has(name)) continue
    if (statSync(path).isDirectory()) result.push(...walk(path))
    else if (!/\.(png|jpg|jpeg|gif|webp|ico|woff2?|pdf|epub|zip)$/i.test(name)) result.push(path)
  }
  return result
}

for (const file of walk('.')) {
  const text = readFileSync(file, 'utf8')
  for (const [label, pattern] of patterns) {
    pattern.lastIndex = 0
    if (pattern.test(text)) errors.push(`${file}: possible ${label}`)
  }
}

if (errors.length > 0) {
  console.error('secret scan failed:')
  for (const error of errors) console.error(`- ${error}`)
  process.exit(1)
}
console.log('secret scan passed')
