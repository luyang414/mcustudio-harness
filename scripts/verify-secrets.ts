import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const skipDirs = ['docs/requirements/archive/', '深入Agent/', '.workbuddy/', '.idea/']
const skipExtensions = /\.(png|jpg|jpeg|gif|webp|ico|woff2?|pdf|epub|zip)$/i
const patterns: Array<[string, RegExp]> = [
  ['OpenAI-style key', /sk-[A-Za-z0-9_-]{20,}/g],
  ['Stripe live key', /sk_live_[0-9A-Za-z]{16,}/g],
  ['AWS access key', /AKIA[0-9A-Z]{16}/g],
  ['GitHub token', /gh[pousr]_[A-Za-z0-9]{20,}/g],
  ['GitHub fine-grained token', /github_pat_[A-Za-z0-9_]{20,}/g],
  ['Slack token', /xox[baprs]-[A-Za-z0-9-]{10,}/g],
  ['private key', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g],
  ['PGP private key', new RegExp('-----BEGIN PGP ' + 'PRIVATE KEY BLOCK-----', 'g')],
]
const errors: string[] = []

const tracked = execFileSync('git', ['ls-files', '-z'], { maxBuffer: 32 * 1024 * 1024 })
  .toString('utf8')
  .split('\0')
  .filter(Boolean)

for (const file of tracked) {
  const normalized = file.split('\\').join('/')
  if (skipDirs.some((prefix) => normalized.startsWith(prefix)) || skipExtensions.test(normalized)) continue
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
console.log(`secret scan passed (${tracked.length} tracked files)`)
