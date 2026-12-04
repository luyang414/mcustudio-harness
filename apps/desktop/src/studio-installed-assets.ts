import { join } from 'node:path'
import { KnowledgeSkillStore, TemplateStore, readKnowledgeContents } from '@agent-desktop/desktop-host/knowledge'
import type { AppPaths } from './app-paths.js'
import type { StudioAssetLocalState } from './project-creation-ui.js'

function localTemplateRows(store: TemplateStore) {
  return store.list().map(template => ({
    templateId: template.templateId,
    version: template.version,
    contentFingerprint: template.contentFingerprint,
    ...(template.manifest.title === undefined ? {} : { title: template.manifest.title }),
    vendor: template.manifest.vendor,
    templateKind: template.manifest.templateKind,
    supports: template.manifest.supports,
  }))
}

function localKnowledgeRows(store: KnowledgeSkillStore) {
  return store.list().flatMap(entry => {
    try {
      const manifest = store.manifest(entry)
      let contents
      try {
        contents = readKnowledgeContents(store.directory(entry), manifest)
      } catch {
        contents = undefined
      }
      return [{
        skillId: entry.skillId,
        version: entry.version,
        contentFingerprint: entry.contentFingerprint,
        title: manifest.title,
        vendor: manifest.vendor,
        ...(manifest.license === undefined ? {} : { license: manifest.license }),
        ...(manifest.distribution === undefined ? {} : { distribution: manifest.distribution }),
        target: manifest.target,
        ...(contents === undefined ? {} : { contents }),
      }]
    } catch {
      return []
    }
  })
}

export function readStudioInstalledAssets(paths: Pick<AppPaths, 'home' | 'knowledgeDir'>): StudioAssetLocalState {
  return {
    templates: localTemplateRows(new TemplateStore({ root: join(paths.home, 'project-templates') })),
    knowledge: localKnowledgeRows(new KnowledgeSkillStore({ root: paths.knowledgeDir })),
  }
}
