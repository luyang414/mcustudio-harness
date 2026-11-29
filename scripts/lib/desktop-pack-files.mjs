import { existsSync, lstatSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'

export function cleanDesktopBuild(root) {
  const repo = realpathSync.native(root)
  for (const project of ['apps/desktop', 'apps/agent-host', 'packages/desktop-protocol']) {
    // Incremental tsc builds leave the output of deleted sources behind.
    const directory = join(repo, project)
    if (realpathSync.native(directory) !== directory) throw new Error(`Unexpected project path: ${directory}`)
    const output = join(directory, 'lib')
    const stat = lstatSync(output, { throwIfNoEntry: false })
    if (stat !== undefined) {
      if (!stat.isDirectory() || realpathSync.native(output) !== output) throw new Error(`Unexpected build output: ${output}`)
      rmSync(output, { recursive: true })
    }
    rmSync(join(directory, 'tsconfig.tsbuildinfo'), { force: true })
  }
}

export function obsoleteKnowledgeFiles(stage) {
  const host = 'node_modules/@agent-desktop/desktop-host'
  const retiredModules = [
    ...['knowledge-browser-contract', 'knowledge-browser', 'knowledge-resources', 'project-mcu'].map(name => `lib/${name}`),
    ...['assets', 'binding', 'contexts', 'executor', 'history', 'protocol', 'runtime', 'settings', 'usart-pin-edit']
      .map(name => `${host}/lib/knowledge/${name}`),
    'node_modules/@agent-desktop/desktop-protocol/lib/project-knowledge',
  ]
  return [
    'node_modules/@agent-desktop/knowledge-assets',
    'resources/knowledge-engine',
    `${host}/resources/knowledge-engine`,
    ...retiredModules.flatMap(module => ['.js', '.js.map', '.d.ts', '.d.ts.map'].map(extension => module + extension)),
  ].filter(path => lstatSync(join(stage, path), { throwIfNoEntry: false }) !== undefined)
}

export function missingKnowledgeFiles(stage) {
  const host = 'node_modules/@agent-desktop/desktop-host'
  return [`${host}/lib/knowledge/query-executor.js`, `${host}/resources/knowledge-reviews.json`]
    .filter(path => !existsSync(join(stage, path)))
}
