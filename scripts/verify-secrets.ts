import { execFileSync, spawnSync } from 'node:child_process'

const skipDirs = ['docs/requirements/archive/', '深入Agent/', '.workbuddy/', '.idea/']
const skipExtensions = /\.(png|jpg|jpeg|gif|webp|ico|woff2?|pdf|epub|zip)$/i

const tracked = execFileSync('git', ['ls-files', '-z'], { maxBuffer: 32 * 1024 * 1024 })
  .toString('utf8')
  .split('\0')
  .filter(Boolean)

const files = tracked.filter((file) => {
  const normalized = file.split('\\').join('/')
  return !skipDirs.some((prefix) => normalized.startsWith(prefix)) && !skipExtensions.test(normalized)
})

const result = spawnSync(
  process.execPath,
  ['node_modules/secretlint/bin/secretlint.js', '--no-glob', '--secretlintrc', '.secretlintrc.json', ...files],
  { stdio: 'inherit' },
)

if (result.error) {
  console.error(result.error)
  process.exit(1)
}
if (result.status !== 0) process.exit(result.status ?? 1)
console.log(`secret scan passed (${files.length} tracked files)`)
