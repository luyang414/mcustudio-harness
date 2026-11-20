import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ProjectWindowRegistry } from '../src/project-window-registry.ts'
import {
  ShellLifecycle,
  type DiagnosticInput,
  type PendingOperation,
  type PendingSnapshot,
  type ProjectCloseDecision,
  type QuitChoice,
  type ReleaseEvidence,
  type ShellEvent,
} from '../src/shell-lifecycle.ts'

const OPERATION: PendingOperation = { operationId: 'op-1', projectRoot: 'D:/Work/A', phase: 'running', kind: 'build' }
const AGENT: PendingOperation = { operationId: 'agent:run-1', projectRoot: 'D:/Work/A', phase: 'running', kind: 'agent' }
const APPROVAL: PendingOperation = { operationId: 'approval:ap-1', projectRoot: 'D:/Work/A', phase: 'awaiting_approval', kind: 'approval' }
const HISTORICAL: PendingOperation = { operationId: 'op-old', projectRoot: 'D:/Work/A', phase: 'unknown', kind: 'build', blocking: false }

class Harness {
  readonly registry = new ProjectWindowRegistry()
  readonly events: ShellEvent[] = []
  readonly closed: string[] = []
  readonly focused: string[] = []
  readonly dialogs: DiagnosticInput[] = []
  readonly projectStopCalls: PendingOperation[][] = []
  readonly exitStopCalls: PendingOperation[][] = []
  readonly evidenceItems: PendingOperation[][] = []
  readonly requestedScopes: string[] = []
  projectPending: PendingSnapshot = { known: true, items: [] }
  allPending: PendingSnapshot = { known: true, items: [] }
  closeDecision: ProjectCloseDecision = 'close'
  closeCalls = 0
  quitChoice: QuitChoice = 'return'
  quitConfirmCalls = 0
  homeOk = true
  homeCalls = 0
  evidence: ReleaseEvidence = { known: true, jobsActive: 0, hostRunning: false, unresolved: [] }
  allowed = 0
  shutdownCalls = 0
  endShutdownCalls = 0
  stopThrows = false
  readonly lifecycle: ShellLifecycle

  constructor(reviewQuitRelease?: (snapshot: PendingSnapshot) => Promise<boolean>) {
    this.lifecycle = new ShellLifecycle({
      windows: this.registry,
      ensureHome: async () => { this.homeCalls += 1; return this.homeOk },
      confirmProjectWindowClose: async () => { this.closeCalls += 1; return this.closeDecision },
      listProjectPending: async projectRoot => { this.requestedScopes.push(`project:${projectRoot}`); return this.projectPending },
      listAllPending: async () => { this.requestedScopes.push('all'); return this.allPending },
      stopProjectOperations: async items => {
        if (this.stopThrows) throw new Error('stop failed')
        this.projectStopCalls.push([...items])
      },
      stopOperations: async items => {
        if (this.stopThrows) throw new Error('stop failed')
        this.exitStopCalls.push([...items])
      },
      projectReleaseEvidence: async (_root, items) => { this.evidenceItems.push([...items]); return this.evidence },
      exitReleaseEvidence: async items => { this.evidenceItems.push([...items]); return this.evidence },
      confirmQuit: async () => { this.quitConfirmCalls += 1; return this.quitChoice },
      ...(reviewQuitRelease === undefined ? {} : { reviewQuitRelease }),
      closeWindow: id => { this.closed.push(id) },
      focusWindow: id => { this.focused.push(id) },
      beginShutdown: () => { this.shutdownCalls += 1 },
      endShutdown: () => { this.endShutdownCalls += 1 },
      showDiagnostic: async input => { this.dialogs.push(input) },
      allowQuit: () => { this.allowed += 1 },
      emit: event => { this.events.push(event) },
      now: () => new Date('2026-11-18T00:00:00.000Z'),
    })
  }

  kinds(): string[] {
    return this.events.map(event => event.kind)
  }
}

describe('关闭工程窗口', () => {
  it('不是最后一个工程窗也要先看本工程活动：有 Agent 轮次就确认', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.lifecycle.openProjectWindow('D:/Work/B', 'w2')
    harness.projectPending = { known: true, items: [AGENT] }
    harness.closeDecision = 'keep'
    harness.events.length = 0

    expect(await harness.lifecycle.closeProjectWindow('w1', 'D:/Work/A')).toBe('kept')
    expect(harness.closeCalls).toBe(1)
    expect(harness.closed).toEqual([])
    expect(harness.kinds()).toEqual(['window.close.requested', 'window.close.confirm', 'window.close.kept'])
  })

  it('非末窗选择「关闭，继续运行」只关本窗口，不打开首页、不停止', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.lifecycle.openProjectWindow('D:/Work/B', 'w2')
    harness.projectPending = { known: true, items: [OPERATION] }
    harness.closeDecision = 'close'

    expect(await harness.lifecycle.closeProjectWindow('w1', 'D:/Work/A')).toBe('closed')
    expect(harness.homeCalls).toBe(0)
    expect(harness.projectStopCalls).toHaveLength(0)
    expect(harness.closed).toEqual(['w1'])
  })

  it('非末窗选择「取消并停止」只停本工程确认过的项', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.lifecycle.openProjectWindow('D:/Work/B', 'w2')
    harness.projectPending = { known: true, items: [OPERATION, AGENT, { ...APPROVAL, blocking: false }] }
    harness.closeDecision = 'stop'

    expect(await harness.lifecycle.closeProjectWindow('w1', 'D:/Work/A')).toBe('closed')
    expect(harness.projectStopCalls).toHaveLength(1)
    expect(harness.projectStopCalls[0]?.map(item => item.operationId)).toEqual(['op-1', 'agent:run-1'])
    expect(harness.exitStopCalls).toHaveLength(0)
    expect(harness.closed).toEqual(['w1'])
    expect(harness.homeCalls).toBe(0)
  })

  it('最后一个工程窗空闲时仍要先让首页可用再关', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.events.length = 0

    expect(await harness.lifecycle.closeProjectWindow('w1', 'D:/Work/A')).toBe('closed')
    expect(harness.closeCalls).toBe(0)
    expect(harness.homeCalls).toBe(1)
    expect(harness.kinds()).toEqual(['window.close.requested', 'home.ensure.start', 'home.ensure.ok', 'window.close.allowed'])
  })

  it('空闲的最后一个工程窗遇到首页创建失败时保留窗口', async () => {
    const harness = new Harness()
    harness.homeOk = false
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')

    expect(await harness.lifecycle.closeProjectWindow('w1', 'D:/Work/A')).toBe('kept')
    expect(harness.closed).toEqual([])
    expect(harness.dialogs.at(-1)?.title).toContain('任务主页')
  })

  it('只有释放证据的历史记录不拦关窗，也不弹确认', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.projectPending = { known: true, items: [HISTORICAL] }
    harness.events.length = 0

    expect(await harness.lifecycle.closeProjectWindow('w1', 'D:/Work/A')).toBe('closed')
    expect(harness.closeCalls).toBe(0)
    expect(harness.kinds()).toEqual(['window.close.requested', 'home.ensure.start', 'home.ensure.ok', 'window.close.allowed'])
  })

  it('停止后释放无法核实时保留窗口', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.projectPending = { known: true, items: [OPERATION] }
    harness.closeDecision = 'stop'
    harness.evidence = { known: true, jobsActive: 1, hostRunning: true, unresolved: ['op-1'] }

    expect(await harness.lifecycle.closeProjectWindow('w1', 'D:/Work/A')).toBe('kept')
    expect(harness.closed).toEqual([])
    expect(harness.dialogs.at(-1)?.title).toContain('操作尚未确认停止')
  })
})

describe('显式退出', () => {
  it('返回任务时保留已发出的停止请求，且不关闭宿主', async () => {
    const reviewed: PendingSnapshot[] = []
    const harness = new Harness(async snapshot => {
      reviewed.push(snapshot)
      return false
    })
    harness.allPending = { known: true, items: [OPERATION] }
    harness.quitChoice = 'stop'
    expect(await harness.lifecycle.requestQuit()).toBe(false)
    expect(reviewed).toEqual([harness.allPending])
    expect(harness.exitStopCalls).toEqual([[OPERATION]])
    expect(harness.evidenceItems).toEqual([])
    expect(harness.endShutdownCalls).toBe(1)
    expect(harness.allowed).toBe(0)
  })

  it('退出枚举用全机清单，而不是只查当前工程', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.allPending = { known: true, items: [{ ...OPERATION, projectRoot: 'D:/Work/B' }] }
    harness.quitChoice = 'return'

    expect(await harness.lifecycle.requestQuit()).toBe(false)
    expect(harness.requestedScopes).toContain('all')
    expect(harness.quitConfirmCalls).toBe(1)
  })

  it('结果未知且没有释放证据的操作拦住退出', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.allPending = { known: true, items: [{ ...OPERATION, phase: 'unknown' }] }
    harness.quitChoice = 'stop'
    harness.evidence = { known: true, jobsActive: 0, hostRunning: false, unresolved: ['op-1'] }

    expect(await harness.lifecycle.requestQuit()).toBe(false)
    expect(harness.allowed).toBe(0)
    expect(harness.dialogs.at(-1)?.title).toContain('仍有操作未确认退出')
    expect(harness.endShutdownCalls).toBe(1)
  })

  it('只有带释放证据的历史记录时不弹确认，直接走停止与检查', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.allPending = { known: true, items: [HISTORICAL] }
    harness.quitChoice = 'return'

    expect(await harness.lifecycle.requestQuit()).toBe(true)
    expect(harness.quitConfirmCalls).toBe(0)
    expect(harness.allowed).toBe(1)
  })

  it('「返回等待」不停止、不释放、不退出', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.allPending = { known: true, items: [OPERATION] }
    harness.quitChoice = 'return'
    harness.events.length = 0

    expect(await harness.lifecycle.requestQuit()).toBe(false)
    expect(harness.exitStopCalls).toHaveLength(0)
    expect(harness.allowed).toBe(0)
    expect(harness.kinds()).toEqual(['quit.request', 'quit.enumerate', 'quit.confirm', 'quit.return'])
  })

  it('收齐证据后只放行一次退出，重复请求合并', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.allPending = { known: true, items: [OPERATION] }
    harness.quitChoice = 'stop'

    expect(await harness.lifecycle.requestQuit()).toBe(true)
    expect(harness.exitStopCalls).toHaveLength(1)
    expect(harness.allowed).toBe(1)
    harness.events.length = 0
    expect(await harness.lifecycle.requestQuit()).toBe(true)
    expect(harness.exitStopCalls).toHaveLength(1)
    expect(harness.kinds()).toEqual(['quit.allowed'])
  })

  it('重复退出请求合并成同一次处置', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.allPending = { known: true, items: [OPERATION] }
    harness.quitChoice = 'stop'

    const first = harness.lifecycle.requestQuit()
    const second = harness.lifecycle.requestQuit()
    expect(await Promise.all([first, second])).toEqual([true, true])
    expect(harness.exitStopCalls).toHaveLength(1)
    expect(harness.kinds().filter(kind => kind === 'quit.coalesced')).toHaveLength(1)
  })

  it('停止过程抛错时不退出并恢复派发', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.allPending = { known: true, items: [OPERATION] }
    harness.quitChoice = 'stop'
    harness.stopThrows = true

    expect(await harness.lifecycle.requestQuit()).toBe(false)
    expect(harness.allowed).toBe(0)
    expect(harness.dialogs.at(-1)?.title).toContain('停止操作时失败')
    expect(harness.endShutdownCalls).toBe(1)
  })

  it('初次为空时关闸口再复查，复查出等待项后返回会恢复派发', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    const first: PendingSnapshot = { known: true, items: [] }
    const second: PendingSnapshot = { known: true, items: [OPERATION] }
    let calls = 0
    // 用闭包替换列表：第一次空、第二次有等待项。
    const lifecycle = new ShellLifecycle({
      windows: harness.registry,
      ensureHome: async () => true,
      confirmProjectWindowClose: async () => 'keep',
      listProjectPending: async () => ({ known: true, items: [] }),
      listAllPending: async () => (calls++ === 0 ? first : second),
      stopProjectOperations: async () => undefined,
      stopOperations: async () => undefined,
      projectReleaseEvidence: async () => ({ known: true, jobsActive: 0, hostRunning: false, unresolved: [] }),
      exitReleaseEvidence: async () => ({ known: true, jobsActive: 0, hostRunning: false, unresolved: [] }),
      confirmQuit: async () => 'return',
      closeWindow: () => undefined,
      focusWindow: () => undefined,
      beginShutdown: () => { harness.shutdownCalls += 1 },
      endShutdown: () => { harness.endShutdownCalls += 1 },
      showDiagnostic: async () => undefined,
      allowQuit: () => { harness.allowed += 1 },
      emit: event => { harness.events.push(event) },
    })
    expect(await lifecycle.requestQuit()).toBe(false)
    expect(harness.shutdownCalls).toBe(1)
    expect(harness.endShutdownCalls).toBe(1)
    expect(harness.kinds().filter(kind => kind === 'quit.enumerate')).toHaveLength(2)
    expect(harness.kinds().at(-1)).toBe('quit.return')
  })

  it('Host 失联导致清单未知时不把空清单当结论', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.allPending = { known: false, items: [] }
    harness.quitChoice = 'return'

    expect(await harness.lifecycle.requestQuit()).toBe(false)
    expect(harness.quitConfirmCalls).toBe(1)
    expect(harness.allowed).toBe(0)
  })
})

describe('首页与多工程', () => {
  it('所有窗口关闭后恢复首页，不无条件退出', async () => {
    const harness = new Harness()
    harness.events.length = 0
    await harness.lifecycle.windowsAllClosed()
    expect(harness.homeCalls).toBe(1)
    expect(harness.allowed).toBe(0)
  })

  it('双工程：关 A 只停 A 的项，B 窗口与操作不受影响', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    harness.lifecycle.openProjectWindow('D:/Work/B', 'w2')
    // 主进程按工程过滤：A 窗口只拿到 A 的项；B 的项只出现在退出清单里。
    harness.projectPending = { known: true, items: [{ operationId: 'op-a', projectRoot: 'D:/Work/A', phase: 'running', kind: 'build' }] }
    harness.allPending = {
      known: true,
      items: [
        { operationId: 'op-a', projectRoot: 'D:/Work/A', phase: 'running', kind: 'build' },
        { operationId: 'op-b', projectRoot: 'D:/Work/B', phase: 'running', kind: 'build' },
      ],
    }
    harness.closeDecision = 'stop'

    expect(await harness.lifecycle.closeProjectWindow('w1', 'D:/Work/A')).toBe('closed')
    expect(harness.projectStopCalls).toHaveLength(1)
    expect(harness.projectStopCalls[0]?.map(item => item.operationId)).toEqual(['op-a'])
    expect(harness.closed).toEqual(['w1'])
    expect(harness.registry.projectWindowCount()).toBe(1)
  })

  it('切换工程后窗口归属改为新工程，旧工程仍可从退出清单查到', async () => {
    const harness = new Harness()
    harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    const moved = harness.lifecycle.moveWindowToProject('w1', 'D:/Work/B')
    expect(moved.focused).toBe(false)
    expect(harness.registry.projectRootForWindow('w1')).toBe(resolve('D:/Work/B'))
    expect(harness.registry.knownProjectRoots().map(root => root.toLowerCase())).toContain(resolve('D:/Work/A').toLowerCase())
    expect(harness.kinds()).toEqual(['project.opened', 'project.moved'])
  })

  it('重复打开同一工程只聚焦原窗口', () => {
    const harness = new Harness()
    const first = harness.lifecycle.openProjectWindow('D:/Work/A', 'w1')
    const again = harness.lifecycle.openProjectWindow('D:/Work/A', 'w2')
    expect(first.focused).toBe(false)
    expect(again.focused).toBe(true)
    expect(harness.focused).toEqual(['w1'])
  })
})
