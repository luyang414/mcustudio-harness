import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { readTypeScriptImports, typescriptSourceExtensions } from './lib/typescript-imports.js'

const hostPath = 'apps/agent-host'
const hostProcessSpecifier = '@agent-desktop/desktop-host/process'
const hostProcessSource = `${hostPath}/src/process.ts`
const desktopMain = 'apps/desktop/src/main.ts'
const baselineName = '.dependency-cruiser-known-violations.json'
const dependencyCruiser = fileURLToPath(new URL('../node_modules/dependency-cruiser/bin/dependency-cruiser.mjs', import.meta.url))

/** Host code exports use an import condition of the form ./lib/<name>.js for src/<name>.ts. */
export function loadHostExportPaths(repoRoot: string): Record<string, [string]> {
  const { name, exports } = JSON.parse(readFileSync(join(repoRoot, hostPath, 'package.json'), 'utf8')) as {
    name: string
    exports: Record<string, { import: string }>
  }

  const paths: Record<string, [string]> = {}
  for (const [entry, target] of Object.entries(exports)) {
    const file = /^\.\/lib\/(.+)\.js$/u.exec(target.import)?.[1]
    if (file === undefined) throw new Error(`Unsupported Host export ${entry}: ${target.import}`)

    const source = `${hostPath}/src/${file}.ts`
    if (!existsSync(join(repoRoot, source))) throw new Error(`Missing source for Host export ${entry}: ${source}`)
    const specifier = entry === '.' ? name : name + entry.slice(1)
    paths[specifier] = [`./${source}`]
  }
  return paths
}

function verifyHostProcessResolution(repoRoot: string, hostPaths: Record<string, [string]>): void {
  const desktopSrc = join(repoRoot, 'apps/desktop/src')
  const files = ts.sys.readDirectory(desktopSrc, typescriptSourceExtensions)
  let mainResolvesHostProcess = false
  for (const file of files) {
    const hasHostResolve = readTypeScriptImports(file)
      .some(({ specifier, viaRequireResolve }) => viaRequireResolve && specifier === hostProcessSpecifier)
    if (!hasHostResolve) continue

    const importer = relative(repoRoot, file).split(sep).join('/')
    if (importer !== desktopMain) {
      throw new Error(`${importer}: require.resolve('${hostProcessSpecifier}') is reserved for ${desktopMain}`)
    }
    mainResolvesHostProcess = true
  }
  if (!mainResolvesHostProcess || hostPaths[hostProcessSpecifier]?.[0] !== `./${hostProcessSource}`) {
    throw new Error(`${desktopMain}: require.resolve('${hostProcessSpecifier}') must resolve to ${hostProcessSource}`)
  }
}

export function buildBoundaryConfig(repoRoot: string, tsconfigFile: string): string {
  const baseConfig = resolve(repoRoot, '.dependency-cruiser.cjs')
  return `
const config = require(${JSON.stringify(baseConfig)})
module.exports = {
  ...config,
  options: { ...config.options, tsConfig: { fileName: ${JSON.stringify(tsconfigFile)} } },
}
`
}

function verifyBoundaries(repoRoot: string): number {
  const targets = ['packages', 'apps', 'capabilities', 'infrastructure']
    .filter(target => existsSync(join(repoRoot, target)))
  const { compilerOptions } = JSON.parse(readFileSync(join(repoRoot, 'tsconfig.base.json'), 'utf8')) as {
    compilerOptions: { paths?: Record<string, string[]> }
  }

  const hostPaths = loadHostExportPaths(repoRoot)
  verifyHostProcessResolution(repoRoot, hostPaths)
  const directory = mkdtempSync(join(tmpdir(), 'mcu-boundaries-'))
  try {
    const tsconfigFile = join(directory, 'tsconfig.json')
    const configFile = join(directory, 'dependency-cruiser.cjs')
    // An explicit input keeps TypeScript from searching the temporary directory for sources.
    writeFileSync(tsconfigFile, JSON.stringify({
      files: [join(repoRoot, hostPath, 'package.json')],
      compilerOptions: {
        ...compilerOptions,
        baseUrl: repoRoot,
        resolveJsonModule: true,
        paths: { ...compilerOptions.paths, ...hostPaths },
      },
    }))
    writeFileSync(configFile, buildBoundaryConfig(repoRoot, tsconfigFile))

    const baseline = join(repoRoot, baselineName)
    const known = existsSync(baseline) ? ['--ignore-known', baseline] : []
    const result = spawnSync(process.execPath, [dependencyCruiser, '--config', configFile, ...known, ...targets], {
      cwd: repoRoot,
      stdio: 'inherit',
    })
    if (result.error !== undefined) throw result.error
    return result.status ?? 1
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = verifyBoundaries(process.cwd())
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
