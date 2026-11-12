import { describe, expect, it } from 'vitest'
import { approvalWarning } from '../approval-warning'
import { makeApproval } from './fixture'

describe('risk notice copy comes from the frozen approval view', () => {
  it('describes a command including its argv', () => {
    const warning = approvalWarning(
      makeApproval({ command: 'node', args: ['build.mjs'], diff: '' }),
      'acl',
    )
    expect(warning?.label).toBe('命令执行')
    expect(warning?.detail).toContain('node build.mjs')
  })

  it('describes an external MCP call and truncates long arguments', () => {
    const warning = approvalWarning(
      makeApproval({
        diff: '',
        external: { server: 'mcu', tool: 'flash', arguments: 'x'.repeat(400) },
      }),
      'acl',
    )
    expect(warning?.label).toBe('外部调用')
    expect(warning?.detail).toContain('mcu/flash')
    expect(warning?.detail.length).toBeLessThan(400)
  })

  it('describes a file write with the frozen diff hash and paths', () => {
    const warning = approvalWarning(makeApproval(), 'acl')
    expect(warning?.label).toBe('文件写入')
    expect(warning?.detail).toContain('sha256-frozen')
    expect(warning?.detail).toContain('src/main.c')
  })

  it('reports a degraded isolation level', () => {
    const warning = approvalWarning(makeApproval(), 'acl-partial')
    expect(warning?.detail).toContain('acl-partial')
  })

  it('has no notice when the approval has no visible side effect', () => {
    expect(approvalWarning(makeApproval({ diff: '' }), 'acl')).toBeUndefined()
  })
})
