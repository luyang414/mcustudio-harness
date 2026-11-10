import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const candidates = ['packages', 'apps', 'capabilities', 'infrastructure']
const targets = candidates.filter((target) => existsSync(target))
const result = spawnSync(
  process.execPath,
  ['node_modules/dependency-cruiser/bin/dependency-cruiser.mjs', '--config', '.dependency-cruiser.cjs', ...targets],
  { stdio: 'inherit' },
)

if (result.error) {
  console.error(result.error)
  process.exit(1)
}

process.exit(result.status ?? 1)
