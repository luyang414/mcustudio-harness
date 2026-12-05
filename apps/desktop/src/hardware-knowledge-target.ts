import type { CodingKnowledgeBindingView } from '@mcustudio/desktop-protocol'
import type { KnowledgeSkillStore } from '@mcustudio/desktop-host/knowledge'
import type { HardwareViewPack } from './hardware-views-contract.js'
import { knowledgeTargetProblem } from './knowledge-targets.js'

type Target = Pick<CodingKnowledgeBindingView, 'part' | 'packageName' | 'skills'>
type SkillPin = Pick<CodingKnowledgeBindingView['skills'][number], 'skillId' | 'version' | 'contentFingerprint'>
type ProjectPackStore = Pick<KnowledgeSkillStore, 'get' | 'manifest' | 'directory'>

export interface HardwareKnowledgeTarget {
  readonly part: string
  readonly packageName: string
  readonly skills: readonly SkillPin[]
}

export function hardwareKnowledgeTarget(binding: CodingKnowledgeBindingView, project?: Target): HardwareKnowledgeTarget | undefined {
  const target = binding.status === 'preview' ? project : binding.status === 'snapshot' ? binding : undefined
  if (target?.part === undefined || target.part === '' || target.packageName === undefined || target.packageName === '') return undefined
  return { part: target.part, packageName: target.packageName, skills: target.skills }
}

/**
 * 工程锁里与当前工程料号和封装匹配的包；用于页头对照会话快照与工程版本。
 * 多包时不能按会话里的旧包名优先，必须按当前工程目标重新选。
 */
export function projectPackFor(
  store: ProjectPackStore,
  projectSkills: readonly SkillPin[],
  part: string,
  packageName: string,
): HardwareViewPack | undefined {
  for (const pin of projectSkills) {
    const entry = store.get(pin.skillId, pin.version)
    if (entry === undefined || entry.contentFingerprint !== pin.contentFingerprint) continue
    if (knowledgeTargetProblem(store, entry, part, packageName) !== undefined) continue
    return { skillId: pin.skillId, version: pin.version, fingerprint: pin.contentFingerprint }
  }
  return undefined
}
