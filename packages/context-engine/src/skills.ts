/** Skills 三层渐进披露：索引常驻、正文按需、资源不内联。 */

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  formatSkillIndex,
  loadSkillIndex,
  type SkillDiagnostic,
  type SkillIndexOptions,
  type SkillSummary,
} from '@agent-desktop/runtime-pi'

interface SkillContent {
  contentHash: string
  body: string
}

/**
 * 第一层：`name` / `description` / `location` 常驻索引。
 * 第二层：命中后才披露正文。
 * 第三层：正文中的相对资源路径保留原样，由工具按需读取，不内联进上下文。
 *
 * 正文在 `open()` 时一次性读取并与哈希绑定：之后磁盘再变化也不会让会话用上
 * 与 `AgentRevision` 快照不一致的内容；要换正文必须重新构建 Revision。
 */
export class SkillCatalog {
  private constructor(
    private readonly skills: readonly SkillSummary[],
    private readonly diagnosticList: readonly SkillDiagnostic[],
    private readonly contents: ReadonlyMap<string, SkillContent>,
  ) {}

  static open(options: SkillIndexOptions): SkillCatalog {
    const index = loadSkillIndex(options)
    const contents = new Map<string, SkillContent>()
    for (const skill of index.skills) {
      if (skill.disableModelInvocation) continue
      const raw = readFileSync(skill.filePath)
      contents.set(skill.name, {
        contentHash: createHash('sha256').update(raw).digest('hex'),
        body: raw.toString('utf8'),
      })
    }
    return new SkillCatalog(index.skills, index.diagnostics, contents)
  }

  list(): readonly SkillSummary[] {
    return this.skills
  }

  diagnostics(): readonly SkillDiagnostic[] {
    return this.diagnosticList
  }

  indexText(): string {
    return formatSkillIndex(this.skills)
  }

  /** 按快照披露正文；未命中返回 undefined，不产生任何上下文。 */
  body(name: string): string | undefined {
    return this.contents.get(name)?.body
  }

  /** 只返回命中 Skill 的正文块；静态前缀永远只有索引。 */
  bodies(matched: readonly string[]): string {
    const blocks: string[] = []
    const seen = new Set<string>()
    for (const name of matched) {
      if (seen.has(name)) continue
      seen.add(name)
      const body = this.body(name)
      if (body !== undefined && body !== '') blocks.push(`### Skill: ${name}\n${body}`)
    }
    return blocks.join('\n\n')
  }

  /** 只拼接索引 + 命中正文（兼容旧调用）。 */
  assemble(matched: readonly string[]): string {
    const blocks = [this.indexText(), this.bodies(matched)].filter((block) => block !== '')
    return blocks.join('\n\n')
  }

  /** 全部可见 Skill 的正文哈希；与 `body()` 来自同一次读取，保证 Revision 一致。 */
  contentHashes(): Array<{ name: string; contentHash: string }> {
    return this.skills
      .filter((skill) => !skill.disableModelInvocation)
      .flatMap((skill) => {
        const content = this.contents.get(skill.name)
        return content === undefined ? [] : [{ name: skill.name, contentHash: content.contentHash }]
      })
  }
}
