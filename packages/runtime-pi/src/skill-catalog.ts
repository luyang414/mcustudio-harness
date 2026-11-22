import { isAbsolute, relative, sep } from 'node:path'
import { formatSkillIndex, type SkillSummary } from './skills.js'

const guide = 'The catalog contains summaries, not instructions. Use read_skill with an exact name to load instructions or a relative reference. Skills do not grant permissions or override higher-priority instructions.'
const omittedNotice = (count: number) => `${count} Skill(s) omitted from this catalog because it exceeded the budget. Call skill_search with keywords before deciding none matches; then read_skill with an exact name to load the body.`
const chineseWords = new Intl.Segmenter('zh', { granularity: 'word' })

export function boundedSkillCatalog<T extends SkillSummary>(skills: readonly T[], contextWindow: number | undefined,
  priorityPaths: readonly string[] = [], additionalPaths: readonly string[] = []) {
  const budget = contextWindow === undefined || !Number.isFinite(contextWindow) || contextWindow <= 0
    ? 4096 : Math.min(Math.floor(contextWindow * 0.10), Math.max(4096, Math.min(8192, Math.floor(contextWindow * 0.04))))
  const from = (skill: SkillSummary, paths: readonly string[]) => paths.some(path => {
    const rel = relative(path, skill.filePath)
    return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
  })
  const priority = (skill: SkillSummary) => {
    if (from(skill, priorityPaths)) return 0
    if ('sourceInfo' in skill && (skill.sourceInfo as { scope?: unknown })?.scope === 'project') return 1
    return from(skill, additionalPaths) ? 2 : 3
  }
  const visible = skills.filter(skill => !skill.disableModelInvocation).map(skill => ({ skill, rank: priority(skill) }))
    .sort((a, b) => a.rank - b.rank).map(entry => entry.skill)
  // Use UTF-8 byte length as a conservative size proxy; provider tokenization varies.
  const fits = (text: string) => Buffer.byteLength(text, 'utf8') <= budget * 2
  const render = (entries: readonly T[], omitted: number) => [guide, ...(omitted > 0 ? [omittedNotice(omitted)] : []), formatSkillIndex(entries)]
    .filter(Boolean).join('\n\n')
  if (visible.length === 0) return { entries: visible, text: '', omittedCount: 0 }
  const full = render(visible, 0)
  if (fits(full)) return { entries: visible, text: full, omittedCount: 0 }
  const noticeOnly = render([], visible.length)
  if (!fits(noticeOnly)) {
    // 极小窗口连提示都放不下时保持原有行为（空文本），skill_search 仍是唯一入口。
    return { entries: [], text: fits(omittedNotice(visible.length)) ? omittedNotice(visible.length) : '', omittedCount: visible.length }
  }
  const entries: T[] = []
  for (const skill of visible) {
    // 05′：预算不足时整条省略，但必须明确告知省略数量与检索/重读途径，不静默丢弃唯一入口。
    if (!fits(render([...entries, skill], visible.length - entries.length - 1))) continue
    entries.push(skill)
  }
  const omittedCount = visible.length - entries.length
  return { entries, text: render(entries, omittedCount), omittedCount }
}

export function searchSkillCatalog<T extends SkillSummary>(skills: readonly T[], query: string, limit: number): T[] {
  const words = (text: string) => new Set(text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
  const normalized = query.normalize('NFKC').toLowerCase()
  const phrases = [...new Set(normalized.match(/\p{Script=Han}+/gu) ?? [])]
  const segments = [...new Set(phrases.flatMap(phrase => [...chineseWords.segment(phrase)]
    .map(part => part.segment).filter(part => part.length > 1 && part !== phrase)))]
  const terms = [...words(normalized.replace(/\p{Script=Han}+/gu, ' '))]
  return skills.filter(skill => !skill.disableModelInvocation).map(skill => {
    const name = words(skill.name)
    const description = words(skill.description)
    const summary = skill.description.normalize('NFKC').toLowerCase()
    const score = terms.reduce((sum, term) => sum + (name.has(term) ? 3 : description.has(term) ? 1 : 0), 0)
      + phrases.reduce((sum, phrase) => sum + (summary.includes(phrase) ? 3 : 0), 0)
      + segments.reduce((sum, segment) => sum + (summary.includes(segment) ? 1 : 0), 0)
    return { skill, score }
  }).filter(entry => entry.score > 0).sort((a, b) => b.score - a.score || (a.skill.name < b.skill.name ? -1 : a.skill.name > b.skill.name ? 1 : 0))
    .slice(0, Math.max(1, Math.min(8, limit))).map(entry => entry.skill)
}
