import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const candidates = ['packages', 'apps', 'capabilities', 'infrastructure']
const targets = candidates.filter((target) => existsSync(target))
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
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
