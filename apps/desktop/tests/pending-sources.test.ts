import { describe, expect, it } from 'vitest'
import { mergePendingSources, projectIdForRoot } from '../src/pending-sources.ts'
import type { PendingOperation } from '../src/shell-lifecycle.ts'

const BUILD: PendingOperation = { operationId: 'op-1', projectRoot: 'D:/Work/A', phase: 'running', kind: 'build' }
const AGENT: PendingOperation = { operationId: 'agent:run-1', projectRoot: 'D:/Work/A', phase: 'running', kind: 'agent' }

describe('工程 ID 派生', () => {
  it('同一工程根得到同一 ID，大小写与尾分隔符不影响结果', () => {
    const id = projectIdForRoot('D:/Work/A')
    expect(id.startsWith('proj-')).toBe(true)
    expect(projectIdForRoot('d:/work/a')).toBe(id)
    expect(projectIdForRoot('D:\\Work\\A')).toBe(id)
  })

  it('不同工程根得到不同 ID', () => {
    expect(projectIdForRoot('D:/Work/A')).not.toBe(projectIdForRoot('D:/Work/B'))
  })
})

describe('未完成项合并', () => {
  it('合并操作 Host 与 Agent 两类来源', () => {
    const merged = mergePendingSources([
      { known: true, items: [BUILD] },
      { known: true, items: [AGENT] },
    ])
    expect(merged.known).toBe(true)
    expect(merged.items.map(item => item.operationId)).toEqual(['op-1', 'agent:run-1'])
  })

  it('任一路未知就整体未知，空清单不能当成没有未完成操作', () => {
    const merged = mergePendingSources([
      { known: true, items: [] },
      { known: false, items: [] },
    ])
    expect(merged.known).toBe(false)
    expect(merged.items).toEqual([])
  })

  it('同一 operationId 只保留一次', () => {
    const merged = mergePendingSources([
      { known: true, items: [BUILD] },
      { known: true, items: [{ ...BUILD, phase: 'queued' }] },
    ])
    expect(merged.items).toHaveLength(1)
    expect(merged.items[0]?.phase).toBe('running')
  })

  it('没有来源时是已知的空清单', () => {
    const merged = mergePendingSources([])
    expect(merged).toEqual({ known: true, items: [] })
  })
})
