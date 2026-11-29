import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
// @ts-expect-error Build overlays are plain JavaScript.
import { alignStandardPresetGuide, standardPresetGuideExplanations } from '../vendor/dsh-frontend/agent-preset-guide.mjs'

const source = 'vendor/dsh-frontend/source/packages/client/ui-agent-preset/src/client/guide-locales.ts'

it('aligns every Standard guide with the locally available capabilities', () => {
  const aligned = alignStandardPresetGuide(readFileSync(source, 'utf8'))
  expect(aligned.match(/guideStandardExplanation/gu)).toHaveLength(8)
  for (const explanation of Object.values(standardPresetGuideExplanations) as string[]) {
    expect(aligned).toContain(JSON.stringify(explanation))
    expect(explanation).not.toMatch(/PTC|plugin management|workflows|插件管理|工作流/iu)
  }
  expect(aligned).not.toContain('It includes Skills, planning, goals, subagents, workflows, plugin management, and context compaction.')
  expect(aligned).not.toContain('包含 Skills、计划、目标、子 Agent、工作流、插件管理和上下文压缩等能力。')
  expect(aligned).not.toContain('PTC changes how tool calls are organized; it is not required for batch tasks.')
})

it('fails loudly when the guide locales change upstream', () => {
  expect(() => alignStandardPresetGuide('changed upstream')).toThrow('no longer matches')
})
