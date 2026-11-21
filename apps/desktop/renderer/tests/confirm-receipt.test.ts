import { describe, expect, it } from 'vitest'
import { describeConfirmReceipt } from '../src/adapters/desktop-client/confirm-receipt'

describe('构建确认回执', () => {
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
