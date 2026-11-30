import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PROJECT_TEMPLATES } from '@agent-desktop/desktop-protocol'
import { generatorEntry } from './project-generator.js'
import type { ProjectSkillManifest } from './project-skills.js'

type TemplateManifest = Pick<ProjectSkillManifest, 'files' | 'generator' | 'content_fingerprint'>
export type ProjectTemplate = typeof PROJECT_TEMPLATES[number]

export function builtInProjectTemplate(id: string) {
  const template = PROJECT_TEMPLATES.find(candidate => candidate.id === id)
  if (template === undefined) throw new Error('此厂商工程模板不可用。')
  const directory = fileURLToPath(new URL(`../../resources/project-templates/${template.id}/`, import.meta.url))
  const manifest = JSON.parse(readFileSync(join(directory, 'template.json'), 'utf8')) as TemplateManifest
  for (const { path, bytes, sha256 } of manifest.files) {
    if (path.split('/').some(segment => !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/u.test(segment))) throw new Error('工程模板路径无效。')
    const content = readFileSync(join(directory, path))
    if (content.length !== bytes || createHash('sha256').update(content).digest('hex') !== sha256) {
      throw new Error(`工程模板完整性检查失败 ${path}`)
    }
  }
  return { directory, manifest, entry: generatorEntry(directory, manifest), vendor: template.id, template }
}
