import { existsSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'
import { readTypeScriptImports, typescriptSourceExtensions } from './lib/typescript-imports.js'

export function scanWorkspaceDeps(repoRoot: string): string[] {
  const missing: string[] = []
  // Check first-party packages and apps. Vendored DSH has its own build and provenance checks.
  for (const group of ['packages', 'apps']) {
    for (const dir of ts.sys.getDirectories(join(repoRoot, group))) {
      const workspace = `${group}/${dir}`
      const packageDir = join(repoRoot, workspace)
      const manifest = join(packageDir, 'package.json')
      if (!existsSync(manifest)) continue

      const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as {
        name: string
        dependencies?: Record<string, string>
        peerDependencies?: Record<string, string>
        optionalDependencies?: Record<string, string>
      }
      const declared = new Set([
        pkg.name,
        ...Object.keys(pkg.dependencies ?? {}),
        ...Object.keys(pkg.peerDependencies ?? {}),
        ...Object.keys(pkg.optionalDependencies ?? {}),
      ])
      const sourceDirs = workspace === 'apps/desktop' ? ['src', 'renderer/src'] : ['src']
      const files = sourceDirs.flatMap(dir => ts.sys.readDirectory(join(packageDir, dir), typescriptSourceExtensions))
      for (const file of files) {
        const importedPackages = new Set(readTypeScriptImports(file)
          .filter(({ specifier }) => specifier.startsWith('@agent-desktop/'))
          .map(({ specifier }) => specifier.split('/').slice(0, 2).join('/')))
        for (const dep of importedPackages) {
          if (!declared.has(dep)) {
            const importer = relative(packageDir, file).split(sep).join('/')
            missing.push(`${workspace}: ${dep} imported by ${importer} but not declared`)
          }
        }
      }
    }
  }
  return missing.sort()
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const missing = scanWorkspaceDeps(process.cwd())
  if (missing.length > 0) {
    console.error(missing.join('\n'))
    process.exitCode = 1
  } else {
    console.log('workspace dependency declarations verified')
  }
}
