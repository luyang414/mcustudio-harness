import {
  readDevicePackage,
  type KnowledgeSkillEntry,
  type KnowledgeSkillManifest,
} from '@agent-desktop/desktop-host/knowledge'
import type { KnowledgeHardwareTarget } from './project-details.js'

type Store = {
  list(): readonly KnowledgeSkillEntry[]
  manifest(entry: KnowledgeSkillEntry): KnowledgeSkillManifest
  directory(entry: KnowledgeSkillEntry): string
}

function manifestParts(manifest: KnowledgeSkillManifest): readonly string[] {
  const target = manifest.target as Record<string, unknown>
  const raw = Array.isArray(target['parts']) ? target['parts'] : [target['part']]
  return raw.filter((part): part is string => typeof part === 'string' && part.trim() !== '')
}

/** 已安装知识包声明的料号与封装；只用于工程页候选，写盘仍由用户确认。 */
export function installedHardwareTargets(store: Store): readonly KnowledgeHardwareTarget[] {
  const seen = new Set<string>()
  const result: KnowledgeHardwareTarget[] = []
  for (const entry of store.list()) {
    let manifest: KnowledgeSkillManifest
    let directory: string
    try {
      manifest = store.manifest(entry)
      directory = store.directory(entry)
    } catch {
      continue
    }
    for (const part of manifestParts(manifest)) {
      let packageName: string | undefined
      try {
        packageName = readDevicePackage({ directory, manifest }, part)
      } catch {
        continue
      }
      if (packageName === undefined) continue
      const key = `${entry.skillId}\u0000${entry.version}\u0000${part}\u0000${packageName}`
      if (seen.has(key)) continue
      seen.add(key)
      result.push({ skillId: entry.skillId, version: entry.version, contentFingerprint: entry.contentFingerprint, part, packageName })
    }
  }
  return result
}

/** 锁定前核对工程目标是否属于该知识包；避免选错系列后仍能写入工程锁。 */
export function knowledgeTargetProblem(
  store: Pick<Store, 'manifest' | 'directory'>,
  entry: KnowledgeSkillEntry,
  part: string,
  packageName: string,
): string | undefined {
  let manifest: KnowledgeSkillManifest
  let directory: string
  try {
    manifest = store.manifest(entry)
    directory = store.directory(entry)
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  const parts = manifestParts(manifest)
  if (!parts.includes(part)) {
    return `知识包 ${entry.skillId}@${entry.version} 不支持料号 ${part}${parts.length === 0 ? '' : `（支持：${parts.join('、')}）`}`
  }
  let expected: string | undefined
  try {
    expected = readDevicePackage({ directory, manifest }, part)
  } catch (error) {
    return `无法读取 ${part} 的引脚定义：${error instanceof Error ? error.message : String(error)}`
  }
  if (expected === undefined) return `知识包缺少 ${part} 的引脚定义`
  if (expected !== packageName) return `封装不匹配：知识包为 ${expected}，工程为 ${packageName}`
  return undefined
}
