import { dirname } from 'node:path'
import { KnowledgeSkillReferencedError, registeredProjectKnowledgeReferences, type KnowledgeSkillStore } from '@agent-desktop/desktop-host/knowledge'
import type { KnowledgeSkillPin } from './knowledge-skills-contract.js'

export function prepareKnowledgeLibraryRemoval(store: KnowledgeSkillStore, pin: KnowledgeSkillPin) {
  const { skillId, version, contentFingerprint } = pin
  const entry = store.get(skillId, version)
  if (entry === undefined || entry.contentFingerprint !== contentFingerprint) throw new Error('知识包版本或指纹已变化')
  let title = skillId
  try { title = store.manifest(entry).title } catch { /* The registry identity still allows removal of a damaged package. */ }
  registeredProjectKnowledgeReferences(store)
  const projectTargets = store.referencesFor(skillId, version)
    .filter(reference => reference.kind === 'project').map(reference => reference.target)
  return {
    title,
    projectRoots: [...new Set(projectTargets.map(target => dirname(target)))].sort((left, right) => left.localeCompare(right)),
    remove() {
      registeredProjectKnowledgeReferences(store)
      try {
        store.remove(skillId, version, {
          expectedContentFingerprint: contentFingerprint,
          acknowledgedProjectTargets: projectTargets,
        })
      } catch (cause) {
        if (!(cause instanceof KnowledgeSkillReferencedError)) throw cause
        if (cause.running) throw new Error('当前轮次正在使用此知识包，请在轮次结束后重试。')
        throw new Error('知识包的引用已变化，请重新确认卸载。')
      }
    },
  }
}
