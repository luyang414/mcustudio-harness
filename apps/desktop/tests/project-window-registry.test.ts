import { describe, expect, it } from 'vitest'
import { canonicalProjectKey, ProjectWindowRegistry } from '../src/project-window-registry.ts'

describe('工程窗口登记', () => {
  it('同一工程重复打开只返回原窗口', () => {
    const registry = new ProjectWindowRegistry()
    const first = registry.openProject('D:/Work/A', 'w1')
    expect(first.focused).toBe(false)
    const again = registry.openProject('D:/Work/A', 'w2')
    expect(again.focused).toBe(true)
    expect(again.windowId).toBe('w1')
    expect(registry.projectWindowCount()).toBe(1)
    expect(registry.window('w2')).toBeUndefined()
  })

  it('按实际路径去重：大小写、尾分隔符与相对写法视为同一工程', () => {
    const registry = new ProjectWindowRegistry()
    registry.openProject('D:/Work/A', 'w1')
    expect(registry.openProject('d:/work/a', 'w2').focused).toBe(true)
    expect(registry.openProject('D:/Work/A/', 'w3').focused).toBe(true)
    expect(registry.openProject('D:\\Work\\A', 'w4').focused).toBe(true)
    expect(registry.projectWindowCount()).toBe(1)
  })

  it('首页单独登记，不占工程窗口名额，重复打开复用同一窗口', () => {
    const registry = new ProjectWindowRegistry()
    registry.openProject('D:/Work/A', 'w1')
    expect(registry.openHome('h1').focused).toBe(false)
    expect(registry.openHome('h2')).toEqual({ windowId: 'h1', focused: true })
    expect(registry.projectWindowCount()).toBe(1)
    expect(registry.homeWindowId()).toBe('h1')
  })

  it('关闭窗口只移除映射，工程仍算已知工程，供退出时枚举', () => {
    const registry = new ProjectWindowRegistry()
    registry.openProject('D:/Work/A', 'w1')
    expect(registry.detach('w1')?.kind).toBe('project')
    expect(registry.window('w1')).toBeUndefined()
    expect(registry.projectWindowCount()).toBe(0)
    expect(registry.knownProjectRoots()).toHaveLength(1)
    expect(registry.knownProjects()[0]?.windowId).toBeUndefined()
  })

  it('未登记窗口不能被当作已信任的发送方', () => {
    const registry = new ProjectWindowRegistry()
    registry.openProject('D:/Work/A', 'w1')
    expect(registry.window('w1')?.kind).toBe('project')
    expect(registry.window('unknown')).toBeUndefined()
  })

  it('切换工程后窗口归属更新，旧工程仍算已知工程', () => {
    const registry = new ProjectWindowRegistry()
    registry.openProject('D:/Work/A', 'w1')
    const moved = registry.reassignProject('w1', 'D:/Work/B')
    expect(moved.focused).toBe(false)
    expect(registry.projectRootForWindow('w1')).toBe('D:\\Work\\B')
    expect(registry.knownProjectRoots().map(root => root.toLowerCase())).toContain('d:\\work\\a')
    expect(registry.windowForProject('D:/Work/A')).toBeUndefined()
  })

  it('切到已有窗口的工程时返回原窗口，不改本窗口归属', () => {
    const registry = new ProjectWindowRegistry()
    registry.openProject('D:/Work/A', 'w1')
    registry.openProject('D:/Work/B', 'w2')
    const moved = registry.reassignProject('w1', 'D:/Work/B')
    expect(moved).toEqual({ projectKey: moved.projectKey, windowId: 'w2', focused: true })
    expect(registry.projectRootForWindow('w1')).toBe('D:\\Work\\A')
  })

  it('规范键解析真实路径；不存在的路径退回绝对路径', () => {
    const key = canonicalProjectKey('D:/Work/A')
    expect(key).toBe(process.platform === 'win32' ? key.toLowerCase() : key)
    expect(key.toLowerCase().endsWith('/a') || key.toLowerCase().endsWith('\\a')).toBe(true)
    expect(canonicalProjectKey('D:/Work/A/')).toBe(key)
  })
})
