import { execFileSync } from 'node:child_process'

const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'

try {
  execFileSync(pnpm, ['exec', 'lefthook', 'install'], { stdio: 'inherit' })
} catch (error) {
  console.warn('lefthook install skipped:', error instanceof Error ? error.message : String(error))
}
