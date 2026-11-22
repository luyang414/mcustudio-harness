import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const { files } = JSON.parse(readFileSync(new URL('../embeddedskills-files.json', import.meta.url), 'utf8'))
const resourcePaths = Object.keys(files).filter(path => !path.startsWith('.github/')
  && !path.startsWith('.') && !path.split('/').includes('tests'))

export function missingEmbeddedSkillFiles(appDirectory) {
  const root = join(appDirectory, 'node_modules', '@agent-desktop', 'desktop-host', 'resources', 'embeddedskills')
  return resourcePaths.filter(path => {
    try {
      return !statSync(join(root, path)).isFile()
    } catch {
      return true
    }
  })
}
