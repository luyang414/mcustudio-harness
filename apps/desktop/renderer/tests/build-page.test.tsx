import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BuildPage, shouldApplyLoadedRecord } from '../src/build/BuildPage'
import { describeConfirmReceipt } from '../src/build/confirm-receipt'

describe('构建记录页', () => {
  it('首次渲染不崩溃，并在配置未知时禁用提交', () => {
    const html = renderToStaticMarkup(<BuildPage />)
    expect(html).toContain('构建记录')
    expect(html).toContain('读取配置')
    expect(html).toContain('提交构建')
    // 配置尚未取得时按钮不可用，避免在未知配置上提交。
    expect(html).toMatch(/提交构建<\/button>/u)
    expect(html).toMatch(/<button type="button" disabled=""[^>]*>提交构建<\/button>/u)
  })

  it('没有记录时给出空状态，详情区提示选择记录', () => {
    const html = renderToStaticMarkup(<BuildPage />)
    expect(html).toContain('还没有构建记录')
    expect(html).toContain('选择一条记录查看详情')
  })

  it('页面不注入 HTML，也不直接读取执行参数', () => {
    const html = renderToStaticMarkup(<BuildPage />)
    expect(html).not.toContain('dangerouslySetInnerHTML')
    expect(html).not.toContain('executable')
    expect(html).not.toContain('argv')
  })

  it('迟到的记录查询不会覆盖当前选择', () => {
    expect(shouldApplyLoadedRecord('op-a', 'op-a')).toBe(true)
    expect(shouldApplyLoadedRecord('op-b', 'op-a')).toBe(false)
    expect(shouldApplyLoadedRecord(undefined, 'op-a')).toBe(false)
  })

  it('确认回执按实际结果提示：阻塞不能显示为已派发', () => {
    const blocked = describeConfirmReceipt({
      lifecycle: 'ended', outcome: 'blocked', outcomeLabel: '被阻塞', failureLabel: '工程配置或构建失败',
    })
    expect(blocked.kind).toBe('error')
    expect(blocked.text).toContain('未派发')
    expect(blocked.text).toContain('被阻塞')
    expect(blocked.text).toContain('工程配置或构建失败')
    const dispatched = describeConfirmReceipt({ lifecycle: 'running' })
    expect(dispatched).toEqual({ kind: 'notice', text: '已确认并派发：running' })
  })

  it('生产回执只有 failureCode 与 reason 时也显示具体原因', () => {
    const production = describeConfirmReceipt({
      lifecycle: 'ended',
      outcome: 'blocked',
      failureCode: 'project_config_error',
      reason: 'build config revision is no longer current',
    })
    expect(production.kind).toBe('error')
    expect(production.text).toContain('未派发')
    expect(production.text).toContain('工程配置或构建失败')
    expect(production.text).toContain('build config revision is no longer current')
  })
})
