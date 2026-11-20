import { describe, expect, it } from 'vitest'
import { escapeHtml, renderHomeHtml } from '../src/home-view.ts'

describe('任务主页渲染', () => {
  it('列出工程根、未完成项与最近构建结论', () => {
    const html = renderHomeHtml({
      generatedAt: '2026-11-19T10:00:00.000Z',
      recentKnown: true,
      projects: [{
        root: 'D:/Work/EXTI',
        operations: [{ operationId: 'op-1', shortId: '#1', phase: 'running' }],
        recent: [{
          operationId: 'op-2',
          shortId: '#2',
          projectId: 'proj-a',
          lifecycle: 'ended',
          lifecycleLabel: '已结束',
          outcomeLabel: '构建成功',
          configLabel: 'gcc-make@1',
          sessionId: 's1',
          updatedAt: '2026-11-19T09:59:00.000Z',
          hexAvailable: true,
        }],
      }],
    })
    expect(html).toContain('D:/Work/EXTI')
    expect(html).toContain('op-1')
    expect(html).toContain('#2')
    expect(html).toContain('gcc-make@1')
    expect(html).toContain('可用 HEX')
    expect(html).toContain('构建成功')
  })

  it('不提供 HEX 的结论不带可用标记', () => {
    const html = renderHomeHtml({
      generatedAt: '2026-11-19T10:00:00.000Z',
      recentKnown: true,
      projects: [{
        root: 'D:/A',
        operations: [],
        recent: [{
          operationId: 'op-3', shortId: '#3', projectId: 'p', lifecycle: 'ended', lifecycleLabel: '已结束',
          outcomeLabel: '产物未确认', configLabel: 'gcc-make@1', sessionId: 's1', updatedAt: '2026-11-19T09:59:00.000Z', hexAvailable: false,
        }],
      }],
    })
    expect(html).not.toContain('可用 HEX')
    expect(html).toContain('产物未确认')
  })

  it('清单未取得时明确说明，而不是显示“没有记录”', () => {
    const html = renderHomeHtml({
      generatedAt: '2026-11-19T10:00:00.000Z',
      recentKnown: false,
      projects: [{ root: 'D:/A', operations: [], recent: [] }],
    })
    expect(html).toContain('未取得最近操作清单')
    expect(html).not.toContain('还没有构建记录')
  })

  it('没有工程或没有操作时给出空状态', () => {
    const empty = renderHomeHtml({ generatedAt: '2026-11-19T10:00:00.000Z', projects: [] })
    expect(empty).toContain('还没有登记过的工程')
    const noOperation = renderHomeHtml({
      generatedAt: '2026-11-19T10:00:00.000Z',
      recentKnown: true,
      projects: [{ root: 'D:/A', operations: [], recent: [] }],
    })
    expect(noOperation).toContain('没有未完成的构建')
    expect(noOperation).toContain('还没有构建记录')
  })

  it('转义工程路径与编号，页面不带脚本', () => {
    const html = renderHomeHtml({
      generatedAt: '2026-11-19T10:00:00.000Z',
      recentKnown: true,
      projects: [{ root: 'D:/A<script>', operations: [{ operationId: 'op-"1"&', shortId: '#1', phase: 'running' }], recent: [] }],
    })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('op-&quot;1&quot;&amp;')
    expect(escapeHtml(`a'b`)).toBe('a&#39;b')
    expect(html).toContain("default-src 'none'")
  })
})
