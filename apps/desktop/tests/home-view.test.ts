import { describe, expect, it } from 'vitest'
import { escapeHtml, renderHomeHtml } from '../src/home-view.ts'

describe('任务主页渲染', () => {
  it('列出工程根与未完成项', () => {
    const html = renderHomeHtml({
      generatedAt: '2026-11-19T10:00:00.000Z',
      projects: [{
        root: 'D:/Work/EXTI',
        operations: [{ operationId: 'op-1', shortId: '#1', phase: 'running' }],
      }],
    })
    expect(html).toContain('D:/Work/EXTI')
    expect(html).toContain('op-1')
    expect(html).toContain('running')
  })

  it('没有工程或没有操作时给出空状态', () => {
    const empty = renderHomeHtml({ generatedAt: '2026-11-19T10:00:00.000Z', projects: [] })
    expect(empty).toContain('还没有登记过的工程')
    const noOperation = renderHomeHtml({
      generatedAt: '2026-11-19T10:00:00.000Z',
      projects: [{ root: 'D:/A', operations: [] }],
    })
    expect(noOperation).toContain('没有未完成的操作')
  })

  it('转义工程路径与编号，页面不带脚本', () => {
    const html = renderHomeHtml({
      generatedAt: '2026-11-19T10:00:00.000Z',
      projects: [{ root: 'D:/A<script>', operations: [{ operationId: 'op-"1"&', shortId: '#1', phase: 'running' }] }],
    })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('op-&quot;1&quot;&amp;')
    expect(escapeHtml(`a'b`)).toBe('a&#39;b')
    expect(html).toContain("default-src 'none'")
  })
})
