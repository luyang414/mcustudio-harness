import { spawnSync } from 'node:child_process'

const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
const targets = ['packages']
const result = spawnSync(
  pnpm,
  ['exec', 'depcruise', '--config', '.dependency-cruiser.cjs', ...targets],
  { stdio: 'inherit', shell: true },
)

if (result.error) {
  console.error(result.error)
  process.exit(1)
}

process.exit(result.status ?? 1)
