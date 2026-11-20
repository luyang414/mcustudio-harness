import { describe, expect, it } from 'vitest'
import { resolveProjectSession, tierForPermissionMode } from '../src/session-binding.ts'

const session = { sessionId: 'session-a', permissionMode: 'workspace-write' as const }

describe('构建请求的会话归属', () => {
  it('活动工程与会话来自同一工程时可用', () => {
    expect(resolveProjectSession({ projectRoot: 'D:/Work/A', activeWorkspaceRoot: 'D:/Work/A', ...session }))
      .toEqual({ sessionId: 'session-a', tier: 'workspace_write' })
  })

  it('工程路径写法不同但身份相同仍可用', () => {
    expect(resolveProjectSession({ projectRoot: 'D:\\Work\\A\\', activeWorkspaceRoot: 'd:/work/a', ...session }))
      .toEqual({ sessionId: 'session-a', tier: 'workspace_write' })
  })

  it('从另一个工程的窗口发起时拒绝借用当前会话', () => {
    expect(resolveProjectSession({ projectRoot: 'D:/Work/B', activeWorkspaceRoot: 'D:/Work/A', ...session }))
      .toBeUndefined()
  })

  it('没有活动会话或没有工程时拒绝', () => {
    expect(resolveProjectSession({ projectRoot: 'D:/Work/A', activeWorkspaceRoot: undefined, ...session })).toBeUndefined()
    expect(resolveProjectSession({ projectRoot: 'D:/Work/A', activeWorkspaceRoot: 'D:/Work/A', sessionId: undefined, permissionMode: 'workspace-write' })).toBeUndefined()
  })

  it('权限档逐档映射，未知档按只读', () => {
    expect(tierForPermissionMode('read-only')).toBe('read_only')
    expect(tierForPermissionMode('workspace-write')).toBe('workspace_write')
    expect(tierForPermissionMode('danger-full-access')).toBe('danger_full_access')
    expect(tierForPermissionMode(undefined)).toBe('read_only')
  })
})
