import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ContextAssembler, SkillCatalog, createHostContextProvider } from '../src/index.ts'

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

function skills(root: string): SkillCatalog {
  const target = join(root, '.agents', 'skills', 'review')
  mkdirSync(target, { recursive: true })
  writeFileSync(
    join(target, 'SKILL.md'),
    '---\nname: mcu-review\ndescription: Review MCU C changes\n---\n\nREVIEW_BODY_MARKER\n',
    'utf8',
  )
  return SkillCatalog.open({
    cwd: root,
    agentDir: join(root, 'agent'),
    skillPaths: [join(root, '.agents', 'skills')],
    includeDefaults: false,
  })
}

describe('HostContextProvider 装配', () => {
  it('静态前缀只有 Skills 索引，正文与状态栏都在动态后缀', () => {
    const root = temp('mcu-hctx-')
    const provider = createHostContextProvider({
      assembler: new ContextAssembler({ staticBase: 'You are a task agent.' }),
      skills: skills(root),
      status: { state: 'running', runId: 'run-1', revisionRef: 'rev-0123456789abcdef' },
      revisionRef: 'rev-0123456789abcdef',
    })
    expect(provider.staticPrefix).toContain('<available_skills>')
    expect(provider.staticPrefix).toContain('mcu-review')
    expect(provider.staticPrefix).not.toContain('REVIEW_BODY_MARKER')
    const suffix = provider.dynamicSuffix()
    expect(suffix.join('\n')).not.toContain('REVIEW_BODY_MARKER')
    expect(suffix.at(-1)?.trimEnd().endsWith('[mcu-status] revision=rev-0123456789abcdef run=run-1 state=running')).toBe(true)
    expect(provider.prefixHash).toHaveLength(64)
    expect(provider.revisionRef).toBe('rev-0123456789abcdef')
  })

  it('命中 Skill 只把正文放进动态段，静态前缀不变', () => {
    const root = temp('mcu-hctx-')
    const assembler = new ContextAssembler({ staticBase: 'You are a task agent.' })
    const withoutHit = createHostContextProvider({ assembler, skills: skills(root) })
    const withHit = createHostContextProvider({ assembler, skills: skills(root), matchedSkills: ['mcu-review'] })
    expect(withHit.staticPrefix).toBe(withoutHit.staticPrefix)
    expect(withHit.prefixHash).toBe(withoutHit.prefixHash)
    expect(withHit.dynamicSuffix().join('\n')).toContain('REVIEW_BODY_MARKER')
    expect(withoutHit.dynamicSuffix().join('\n')).not.toContain('REVIEW_BODY_MARKER')
  })

  it('状态由回调实时读取，每轮 systemPrompt 都刷新', () => {
    const root = temp('mcu-hctx-')
    let state = 'running'
    const provider = createHostContextProvider({
      assembler: new ContextAssembler({ staticBase: 'You are a task agent.' }),
      skills: skills(root),
      status: () => ({ state, runId: 'run-1' }),
    })
    expect(provider.systemPrompt?.()).toContain('state=running')
    state = 'done'
    expect(provider.systemPrompt?.()).toContain('state=done')
    expect(provider.staticPrefix).not.toContain('state=')
  })
})
