import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SkillCatalog } from '../src/index.ts'

const roots: string[] = []

function temp(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // 宿主删除保护可能拦截
    }
  }
})

function writeSkill(root: string, dir: string, name: string, description: string, body: string, extra = ''): void {
  const target = join(root, '.agents', 'skills', dir)
  mkdirSync(target, { recursive: true })
  writeFileSync(
    join(target, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n${extra}---\n\n${body}\n`,
    'utf8',
  )
}

function catalogFor(root: string): SkillCatalog {
  return SkillCatalog.open({
    cwd: root,
    agentDir: join(root, 'agent'),
    skillPaths: [join(root, '.agents', 'skills')],
    includeDefaults: false,
  })
}

describe('Skills 三层渐进披露', () => {
  it('索引只含元数据，未命中不读正文', () => {
    const root = temp('mcu-skill-')
    writeSkill(root, 'review', 'mcu-review', 'Review MCU C changes', 'REVIEW_BODY_MARKER')
    writeSkill(root, 'docs', 'mcu-doc', 'Write MCU docs', 'DOC_BODY_MARKER')
    const catalog = catalogFor(root)
    const index = catalog.indexText()
    expect(index).toContain('mcu-review')
    expect(index).toContain('mcu-doc')
    expect(index).not.toContain('REVIEW_BODY_MARKER')
    expect(index).not.toContain('DOC_BODY_MARKER')
    expect(catalog.assemble([])).toBe(index)
    expect(catalog.assemble([])).not.toContain('REVIEW_BODY_MARKER')
  })

  it('构建后修改正文，披露内容与哈希快照仍一致', () => {
    const root = temp('mcu-skill-')
    writeSkill(root, 'review', 'mcu-review', 'Review MCU C changes', 'SNAPSHOT_BODY')
    const catalog = catalogFor(root)
    const hashes = catalog.contentHashes()
    expect(hashes).toHaveLength(1)
    // 首次披露前改盘：正文与哈希必须来自同一次快照读取。
    writeSkill(root, 'review', 'mcu-review', 'Review MCU C changes', 'CHANGED_BODY')
    expect(catalog.body('mcu-review')).toContain('SNAPSHOT_BODY')
    expect(catalog.body('mcu-review')).not.toContain('CHANGED_BODY')
    expect(catalog.contentHashes()).toEqual(hashes)
  })

  it('命中才拼接正文，未命中正文不进入上下文', () => {
    const root = temp('mcu-skill-')
    writeSkill(root, 'review', 'mcu-review', 'Review MCU C changes', 'REVIEW_BODY_MARKER')
    writeSkill(root, 'docs', 'mcu-doc', 'Write MCU docs', 'DOC_BODY_MARKER')
    const catalog = catalogFor(root)
    const prompt = catalog.assemble(['mcu-review'])
    expect(prompt).toContain('REVIEW_BODY_MARKER')
    expect(prompt).not.toContain('DOC_BODY_MARKER')
    expect(catalog.body('mcu-missing')).toBeUndefined()
  })

  it('disable-model-invocation 的 Skill 不进索引也不可加载', () => {
    const root = temp('mcu-skill-')
    writeSkill(root, 'internal', 'internal-only', 'Internal only', 'INTERNAL_BODY', 'disable-model-invocation: true\n')
    const catalog = catalogFor(root)
    expect(catalog.indexText()).toBe('')
    expect(catalog.body('internal-only')).toBeUndefined()
    expect(catalog.assemble(['internal-only'])).toBe('')
  })
})
