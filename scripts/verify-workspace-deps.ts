import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const groups = ['packages', 'apps'] as const
const missing: string[] = []
for (const group of groups) {
for (const dir of readdirSync(group)) {
  const pkg = JSON.parse(readFileSync(join(group, dir, 'package.json'), 'utf8')) as {
    dependencies?: Record<string, string>
  }
  const deps = new Set(Object.keys(pkg.dependencies ?? {}))
  const srcDir = join(group, dir, 'src')
  let files: string[] = []
  try {
    files = readdirSync(srcDir).filter((name) => name.endsWith('.ts'))
  } catch {
    continue
  }
  for (const file of files) {
    const source = readFileSync(join(srcDir, file), 'utf8')
    for (const match of source.matchAll(/from\s+['"](@agent-desktop\/[^'"]+)['"]/g)) {
      const dep = match[1]?.split('/').slice(0, 2).join('/')
      if (!dep) continue
      if (dep === `@agent-desktop/${dir}`) continue
      if (!deps.has(dep)) missing.push(`${group}/${dir}: ${dep} imported by src/${file} but not declared`)
    }
  }
}
}
if (missing.length > 0) {
  console.error(missing.join('\n'))
  process.exit(1)
}
console.log('workspace dependency declarations verified')
