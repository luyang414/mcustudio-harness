#!/usr/bin/env node
/**
 * S4 桌面壳生命周期受控运行项（无可见窗口，不启动 Playwright/CDP）。
 *
 * 驱动真实的 ProjectWindowRegistry + ShellLifecycle，用假窗口、假对话框和假 Host 记录
 * 三条路径与 DD-03 §3.1 的边界判例：
 * - 关闭最后一个工程窗 → 首页可查原操作 → 重开接回；
 * - 首页创建失败保留现场；
 * - 显式退出（返回等待/停止后退出/释放未知/重复请求/已关窗工程/重启恢复）；
 * - 双工程并存时只处理被关闭的那个工程；
 * - 「提交 → 关窗 → 首页找回 → 退出清单」用同一个 operationId 串起来。
 *
 * 用法（在 Harness 仓库根目录，先 pnpm exec tsc -b）：
 *   node scripts/verify-shell-lifecycle.mjs --evidence <目录>
 *
 * 任一判例偏离预期时命令返回非零。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '..')
const argument = (name, fallback) => {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1] : fallback
}
const evidenceRoot = resolve(argument('evidence', join(process.env['TEMP'] ?? repo, 'shell-lifecycle-evidence')))
mkdirSync(evidenceRoot, { recursive: true })

const desktopLib = join(repo, 'apps', 'desktop', 'lib')
let ProjectWindowRegistry
let ShellLifecycle
try {
  ({ ProjectWindowRegistry } = await import(new URL('../apps/desktop/lib/project-window-registry.js', import.meta.url).href))
  ;({ ShellLifecycle } = await import(new URL('../apps/desktop/lib/shell-lifecycle.js', import.meta.url).href))
} catch (error) {
  console.error(`无法加载 ${desktopLib} 下的构建产物；先运行 pnpm exec tsc -b。`)
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(2)
}

const PROJECT_A = 'D:/WorkSpace/projects/exti-a'
const PROJECT_B = 'D:/WorkSpace/projects/uart-b'
const samePath = (left, right) => resolve(left).toLowerCase() === resolve(right).toLowerCase()

/** 假桌面：窗口只存在于集合里，Host 用一份操作清单代替。 */
function createHarness(options = {}) {
  const registry = new ProjectWindowRegistry()
  const state = {
    events: [],
    effects: [],
    openWindows: new Map(),
    homeModel: [],
    homeCalls: 0,
    homeOk: options.homeOk ?? true,
    closeDecision: options.closeDecision ?? 'close',
    dialogs: [],
    projectStops: [],
    exitStops: [],
    evidenceItems: [],
    allowed: 0,
    quitChoice: options.quitChoice ?? 'stop',
    quitConfirmCalls: 0,
    closeCalls: 0,
    evidence: options.evidence ?? { known: true, jobsActive: 0, hostRunning: false, unresolved: [] },
    operations: options.operations ?? [],
    allOperations: options.allOperations,
    pendingKnown: options.pendingKnown ?? true,
    pendingQueue: [],
    pendingRequests: [],
    shutdownCalls: 0,
    endShutdownCalls: 0,
    stopThrows: options.stopThrows ?? false,
  }
  const allOperations = () => state.allOperations ?? state.operations
  const releaseEvidence = async items => {
    state.evidenceItems.push(items.map(item => item.operationId))
    return typeof state.evidenceFn === 'function' ? state.evidenceFn(items) : state.evidence
  }
  const lifecycle = new ShellLifecycle({
    windows: registry,
    ensureHome: async () => {
      state.homeCalls += 1
      if (!state.homeOk) return false
      state.homeModel.push({
        at: new Date().toISOString(),
        projects: registry.knownProjects().map(project => ({
          root: project.root,
          operations: allOperations()
            .filter(operation => samePath(operation.projectRoot, project.root))
            .map(operation => ({ operationId: operation.operationId, phase: operation.phase })),
        })),
      })
      return true
    },
    confirmProjectWindowClose: async () => { state.closeCalls += 1; return state.closeDecision },
    listProjectPending: async projectRoot => {
      state.pendingRequests.push(`project:${projectRoot}`)
      return {
        known: state.pendingKnown,
        items: allOperations().filter(operation => samePath(operation.projectRoot, projectRoot)),
      }
    },
    listAllPending: async () => {
      state.pendingRequests.push('all')
      const queued = state.pendingQueue.shift()
      if (queued !== undefined) return queued
      return { known: state.pendingKnown, items: allOperations() }
    },
    stopProjectOperations: async items => {
      if (state.stopThrows) throw new Error('stop failed')
      state.projectStops.push(items.map(item => item.operationId))
    },
    stopOperations: async items => {
      if (state.stopHook !== undefined) await state.stopHook(items)
      if (state.stopThrows) throw new Error('stop failed')
      state.exitStops.push(items.map(item => item.operationId))
    },
    projectReleaseEvidence: async (_root, items) => releaseEvidence(items),
    exitReleaseEvidence: releaseEvidence,
    confirmQuit: async () => { state.quitConfirmCalls += 1; return state.quitChoice },
    closeWindow: id => {
      state.openWindows.delete(id)
      state.effects.push({ kind: 'window.destroyed', windowId: id })
    },
    focusWindow: id => { state.effects.push({ kind: 'window.focused', windowId: id }) },
    beginShutdown: () => { state.shutdownCalls += 1; state.effects.push({ kind: 'dispatch.closed' }) },
    endShutdown: () => { state.endShutdownCalls += 1; state.effects.push({ kind: 'dispatch.open' }) },
    showDiagnostic: async input => { state.dialogs.push(input) },
    allowQuit: () => { state.allowed += 1 },
    emit: event => { state.events.push(event) },
  })
  const harness = { registry, state, lifecycle }
  activeHarness = harness
  return harness
}

function openProject(harness, root, suffix) {
  const windowId = `win-${suffix}`
  const result = harness.lifecycle.openProjectWindow(root, windowId)
  if (!result.focused) harness.state.openWindows.set(result.windowId, root)
  return result
}

function eventKinds(harness) {
  return harness.state.events.map(event => event.kind)
}

function kindsSince(harness, index) {
  return harness.state.events.slice(index).map(event => event.kind)
}

let activeHarness
const GROUPS = []

function group(name, description, run) {
  GROUPS.push({ name, description, run })
}

group('close-last-window', '关闭最后一个工程窗 → 首页可查原操作 → 重开接回同一 operationId', async () => {
  const harness = createHarness({ operations: [{ operationId: 'op-exti-1', projectRoot: PROJECT_A, phase: 'running', kind: 'build' }] })
  const opened = openProject(harness, PROJECT_A, 'a1')
  const mark = harness.state.events.length

  const outcome = await harness.lifecycle.closeProjectWindow('win-a1', PROJECT_A)
  const closeEvents = kindsSince(harness, mark)
  const windowsAfterClose = harness.state.openWindows.size
  const homeOperations = harness.state.homeModel.at(-1)?.projects.flatMap(project => project.operations.map(operation => operation.operationId)) ?? []
  const reopen = openProject(harness, PROJECT_A, 'a2')

  return {
    passed: outcome === 'closed'
      && JSON.stringify(closeEvents) === JSON.stringify(['window.close.requested', 'window.close.confirm', 'home.ensure.start', 'home.ensure.ok', 'window.close.allowed'])
      && windowsAfterClose === 0
      && homeOperations.includes('op-exti-1')
      && reopen.projectKey === opened.projectKey
      && harness.state.allowed === 0
      && harness.state.projectStops.length === 0,
    expect: ['close 顺序：requested → confirm → home.start → home.ok → allowed', '首页模型包含原 operationId', '重开得到同一 projectKey', '关窗不停止、不退出'],
    actual: { outcome, closeEvents, projectKeyBefore: opened.projectKey, projectKeyAfter: reopen.projectKey, homeOperations, projectStops: harness.state.projectStops, quitAllowed: harness.state.allowed },
  }
})

group('home-failure', '有待处置项时首页打不开：保留工程窗、构建与诊断', async () => {
  const harness = createHarness({
    homeOk: false,
    operations: [{ operationId: 'op-exti-1', projectRoot: PROJECT_A, phase: 'running', kind: 'build' }],
  })
  openProject(harness, PROJECT_A, 'a1')
  const mark = harness.state.events.length
  const outcome = await harness.lifecycle.closeProjectWindow('win-a1', PROJECT_A)
  const events = kindsSince(harness, mark)
  return {
    passed: outcome === 'kept'
      && JSON.stringify(events) === JSON.stringify(['window.close.requested', 'window.close.confirm', 'home.ensure.start', 'home.ensure.failed', 'window.close.kept'])
      && harness.state.openWindows.size === 1
      && harness.state.projectStops.length === 0
      && harness.state.dialogs.length === 1,
    expect: ['首页失败保留窗口', '构建未被停止', '留下诊断'],
    actual: { outcome, events, windowsOpen: harness.state.openWindows.size, dialogs: harness.state.dialogs.map(dialog => dialog.title) },
  }
})

group('idle-home-failure', '空闲末窗遇到首页创建失败：窗口保留并给诊断', async () => {
  const harness = createHarness({ homeOk: false })
  openProject(harness, PROJECT_A, 'a1')
  const mark = harness.state.events.length
  const outcome = await harness.lifecycle.closeProjectWindow('win-a1', PROJECT_A)
  const events = kindsSince(harness, mark)
  return {
    passed: outcome === 'kept' && harness.state.openWindows.size === 1 && harness.state.dialogs.length === 1
      && JSON.stringify(events) === JSON.stringify(['window.close.requested', 'home.ensure.start', 'home.ensure.failed', 'window.close.kept']),
    expect: ['没有未完成项也要先等首页可用', '失败保留窗口与诊断'],
    actual: { outcome, events, windowsOpen: harness.state.openWindows.size },
  }
})

group('double-project-close', '双工程并存：关 A 只停 A，B 窗口与操作不受影响（主进程尚未支持多工程，见 result）', async () => {
  const harness = createHarness({
    closeDecision: 'stop',
    operations: [{ operationId: 'op-a', projectRoot: PROJECT_A, phase: 'running', kind: 'build' }],
    allOperations: [
      { operationId: 'op-a', projectRoot: PROJECT_A, phase: 'running', kind: 'build' },
      { operationId: 'op-b', projectRoot: PROJECT_B, phase: 'running', kind: 'build' },
    ],
  })
  openProject(harness, PROJECT_A, 'a1')
  openProject(harness, PROJECT_B, 'b1')
  const mark = harness.state.events.length

  const closedA = await harness.lifecycle.closeProjectWindow('win-a1', PROJECT_A)
  const closeEvents = kindsSince(harness, mark)
  const windowsAfter = [...harness.state.openWindows.values()]
  const exitStopsAfterClose = [...harness.state.exitStops]
  const projectStopsAfterClose = harness.state.projectStops.map(entry => [...entry])

  const quitMark = harness.state.events.length
  const allowed = await harness.lifecycle.requestQuit()
  const quitEvents = kindsSince(harness, quitMark)

  return {
    passed: closedA === 'closed'
      && JSON.stringify(closeEvents) === JSON.stringify(['window.close.requested', 'window.close.confirm', 'window.close.stop.start', 'window.close.stop.done', 'window.close.allowed'])
      && JSON.stringify(projectStopsAfterClose) === JSON.stringify([['op-a']])
      && exitStopsAfterClose.length === 0
      && windowsAfter.length === 1 && samePath(windowsAfter[0], PROJECT_B)
      && allowed === true
      && JSON.stringify(harness.state.exitStops[0]) === JSON.stringify(['op-a', 'op-b'])
      && quitEvents.includes('quit.allowed'),
    expect: [
      '关 A：只停 op-a（projectStops=[op-a]），没有调用全应用停止',
      'B 窗口仍在，A 已关闭',
      '随后退出才走全应用停止，清单含 op-a 与 op-b',
    ],
    actual: {
      closedA,
      closeEvents,
      projectStops: harness.state.projectStops,
      exitStops: harness.state.exitStops,
      windowsAfter,
      quitEvents,
      limitation: '主进程当前只持有一个 client 与 workspaceRoot：登记表支持双工程，但真实应用同时只能有一个工程窗口在运行；本判例在 shell-lifecycle 层验证分流语义。',
    },
  }
})

group('agent-only-close', '只有 Agent 活动时关窗仍要确认；选「返回处理」保留窗口', async () => {
  const harness = createHarness({
    operations: [
      { operationId: 'agent:run-1', projectRoot: PROJECT_A, phase: 'running', kind: 'agent' },
      { operationId: 'approval:ap-1', projectRoot: PROJECT_A, phase: 'awaiting_approval', kind: 'approval' },
    ],
    closeDecision: 'keep',
  })
  openProject(harness, PROJECT_A, 'a1')
  const mark = harness.state.events.length
  const outcome = await harness.lifecycle.closeProjectWindow('win-a1', PROJECT_A)
  const events = kindsSince(harness, mark)
  return {
    passed: outcome === 'kept'
      && JSON.stringify(events) === JSON.stringify(['window.close.requested', 'window.close.confirm', 'window.close.kept'])
      && harness.state.openWindows.size === 1 && harness.state.projectStops.length === 0,
    expect: ['Agent 轮次与待确认动作进入清单并触发确认', '返回处理不停止、不关窗'],
    actual: { outcome, events, projectStops: harness.state.projectStops },
  }
})

group('agent-only-quit', '只有 Agent 活动时退出仍要确认；返回等待不停止', async () => {
  const harness = createHarness({
    operations: [{ operationId: 'agent:run-1', projectRoot: PROJECT_A, phase: 'running', kind: 'agent' }],
    quitChoice: 'return',
  })
  openProject(harness, PROJECT_A, 'a1')
  const allowed = await harness.lifecycle.requestQuit()
  return {
    passed: allowed === false && harness.state.quitConfirmCalls !== 0 && harness.state.exitStops.length === 0 && harness.state.allowed === 0,
    expect: ['弹确认', '返回等待不停止、不退出'],
    actual: { allowed, events: eventKinds(harness), exitStops: harness.state.exitStops, quitAllowed: harness.state.allowed },
  }
})

group('duplicate-open', '重复打开同一工程只聚焦，不新建窗口', async () => {
  const harness = createHarness()
  const first = openProject(harness, PROJECT_A, 'a1')
  const again = openProject(harness, PROJECT_A, 'a2')
  return {
    passed: first.focused === false && again.focused === true && again.windowId === 'win-a1'
      && harness.state.openWindows.size === 1 && eventKinds(harness).join(',') === 'project.opened,project.focused',
    expect: ['第二次打开返回原窗口', '窗口数仍为 1'],
    actual: { first, again, windows: harness.state.openWindows.size, events: eventKinds(harness) },
  }
})

group('fast-close-two', '快速关闭两个工程窗：先关只摘映射，末窗先交接首页再关', async () => {
  const harness = createHarness()
  openProject(harness, PROJECT_A, 'a1')
  openProject(harness, PROJECT_B, 'b1')
  const mark = harness.state.events.length
  const first = await harness.lifecycle.closeProjectWindow('win-a1', PROJECT_A)
  const firstEvents = kindsSince(harness, mark)
  const mark2 = harness.state.events.length
  const second = await harness.lifecycle.closeProjectWindow('win-b1', PROJECT_B)
  const secondEvents = kindsSince(harness, mark2)
  return {
    passed: first === 'closed' && second === 'closed'
      && JSON.stringify(firstEvents) === JSON.stringify(['window.close.requested', 'window.close.allowed'])
      && JSON.stringify(secondEvents) === JSON.stringify(['window.close.requested', 'home.ensure.start', 'home.ensure.ok', 'window.close.allowed'])
      && harness.state.homeCalls === 1 && harness.state.allowed === 0,
    expect: ['非末窗不打开首页', '末窗先打开首页再关', '不触发退出'],
    actual: { first, second, firstEvents, secondEvents, homeCalls: harness.state.homeCalls },
  }
})

group('quit-return', '显式退出选「返回等待」：不停止、不释放、不退出', async () => {
  const harness = createHarness({
    operations: [{ operationId: 'op-exti-1', projectRoot: PROJECT_A, phase: 'running', kind: 'build' }],
    quitChoice: 'return',
  })
  openProject(harness, PROJECT_A, 'a1')
  const allowed = await harness.lifecycle.requestQuit()
  return {
    passed: allowed === false && harness.state.exitStops.length === 0 && harness.state.allowed === 0 && eventKinds(harness).includes('quit.return'),
    expect: ['返回 false', '没有停止', '没有放行', '记录 quit.return'],
    actual: { allowed, exitStops: harness.state.exitStops, quitAllowed: harness.state.allowed, events: eventKinds(harness) },
  }
})

group('quit-stop-once', '停止后收齐证据才放行；重复请求合并为一次退出', async () => {
  const harness = createHarness({
    operations: [
      { operationId: 'op-exti-1', projectRoot: PROJECT_A, phase: 'running', kind: 'build' },
      { operationId: 'op-uart-1', projectRoot: PROJECT_B, phase: 'queued', kind: 'build' },
    ],
    quitChoice: 'stop',
  })
  openProject(harness, PROJECT_A, 'a1')
  const allowed = await harness.lifecycle.requestQuit()
  const firstAllowed = harness.state.allowed
  const mark = harness.state.events.length
  const again = await harness.lifecycle.requestQuit()
  const repeatEvents = kindsSince(harness, mark)
  return {
    passed: allowed === true && again === true && harness.state.exitStops.length === 1
      && firstAllowed === 1 && harness.state.allowed === 1
      && JSON.stringify(repeatEvents) === JSON.stringify(['quit.allowed']),
    expect: ['一次全应用停止包含两项', '放行恰好一次', '再次请求只回已放行'],
    actual: { allowed, again, exitStops: harness.state.exitStops, quitAllowed: harness.state.allowed, repeatEvents },
  }
})

group('quit-coalesced', '并发重复退出请求合并成同一次处置', async () => {
  const harness = createHarness({
    operations: [{ operationId: 'op-exti-1', projectRoot: PROJECT_A, phase: 'running', kind: 'build' }],
    quitChoice: 'stop',
  })
  openProject(harness, PROJECT_A, 'a1')
  const [first, second] = await Promise.all([harness.lifecycle.requestQuit(), harness.lifecycle.requestQuit()])
  return {
    passed: first === true && second === true && harness.state.exitStops.length === 1 && harness.state.allowed === 1
      && eventKinds(harness).filter(kind => kind === 'quit.coalesced').length === 1,
    expect: ['两次请求都 true', '只停止一次、放行一次', '记录一次 quit.coalesced'],
    actual: { first, second, exitStops: harness.state.exitStops, quitAllowed: harness.state.allowed, events: eventKinds(harness) },
  }
})

group('quit-release-unknown', '释放无法核实时不提前退出，并保留核对入口', async () => {
  const harness = createHarness({
    operations: [{ operationId: 'op-exti-1', projectRoot: PROJECT_A, phase: 'running', kind: 'build' }],
    quitChoice: 'stop',
    evidence: { known: true, jobsActive: 2, hostRunning: true, unresolved: ['op-exti-1'] },
  })
  openProject(harness, PROJECT_A, 'a1')
  const allowed = await harness.lifecycle.requestQuit()
  const blocked = harness.state.events.filter(event => event.kind === 'quit.blocked').at(-1)
  return {
    passed: allowed === false && harness.state.allowed === 0
      && blocked?.detail?.reason === 'release-unconfirmed'
      && (harness.state.dialogs.at(-1)?.detail ?? '').includes('op-exti-1')
      && harness.state.endShutdownCalls === 1,
    expect: ['不放行', '记录 quit.blocked', '诊断带出 operationId', '恢复派发'],
    actual: { allowed, quitAllowed: harness.state.allowed, blocked, endShutdownCalls: harness.state.endShutdownCalls },
  }
})

group('restart-recovery', '重启后未打开窗口的工程仍进退出清单；无释放证据的 unknown 拦住退出', async () => {
  const harness = createHarness({
    // 本次只打开 B；A 是上次运行留下的工程，没有窗口。
    operations: [{ operationId: 'op-b', projectRoot: PROJECT_B, phase: 'running', kind: 'build' }],
    allOperations: [
      { operationId: 'op-b', projectRoot: PROJECT_B, phase: 'running', kind: 'build' },
      { operationId: 'op-a-old', projectRoot: PROJECT_A, phase: 'unknown', kind: 'build' },
    ],
    quitChoice: 'stop',
    evidence: { known: true, jobsActive: 0, hostRunning: false, unresolved: ['op-a-old'] },
  })
  openProject(harness, PROJECT_B, 'b1')
  const allowed = await harness.lifecycle.requestQuit()
  const blocked = harness.state.events.filter(event => event.kind === 'quit.blocked').at(-1)
  return {
    passed: allowed === false
      && harness.state.exitStops[0]?.includes('op-a-old')
      && harness.state.exitStops[0]?.includes('op-b')
      && blocked?.detail?.reason === 'release-unconfirmed'
      && harness.state.allowed === 0,
    expect: [
      '退出清单包含未打开窗口的工程 A 的 unknown 项',
      '无释放证据的 unknown 拦住退出',
      '应用保持打开',
    ],
    actual: { allowed, exitStops: harness.state.exitStops, blocked, quitAllowed: harness.state.allowed },
  }
})

group('release-evidence-recorded', '取得释放证据的历史 unknown 不再拦退出', async () => {
  const harness = createHarness({
    operations: [{ operationId: 'op-b', projectRoot: PROJECT_B, phase: 'running', kind: 'build' }],
    allOperations: [
      { operationId: 'op-b', projectRoot: PROJECT_B, phase: 'running', kind: 'build' },
      { operationId: 'op-a-old', projectRoot: PROJECT_A, phase: 'unknown', kind: 'build', blocking: false },
    ],
    quitChoice: 'stop',
  })
  openProject(harness, PROJECT_B, 'b1')
  const allowed = await harness.lifecycle.requestQuit()
  return {
    passed: allowed === true && harness.state.exitStops[0]?.length === 1 && harness.state.exitStops[0]?.[0] === 'op-b'
      && harness.state.evidenceItems[0]?.length === 1
      && harness.state.allowed === 1,
    expect: ['已有释放证据的历史项不进入停止清单', '退出正常放行'],
    actual: { allowed, exitStops: harness.state.exitStops, evidenceItems: harness.state.evidenceItems, quitAllowed: harness.state.allowed },
  }
})

group('quit-closed-window-build', '退出清单包含窗口已关闭的工程', async () => {
  const harness = createHarness({
    operations: [{ operationId: 'op-exti-1', projectRoot: PROJECT_A, phase: 'running', kind: 'build' }],
    quitChoice: 'stop',
  })
  openProject(harness, PROJECT_A, 'a1')
  await harness.lifecycle.closeProjectWindow('win-a1', PROJECT_A)
  const allowed = await harness.lifecycle.requestQuit()
  return {
    passed: allowed === true && harness.state.exitStops.length === 1
      && JSON.stringify(harness.state.exitStops[0]) === JSON.stringify(['op-exti-1']),
    expect: ['关窗后工程仍在退出清单', '停止调用带出 op-exti-1'],
    actual: { allowed, exitStops: harness.state.exitStops, events: eventKinds(harness) },
  }
})

group('quit-host-lost', 'Host 失联导致清单未知时不把空清单当结论', async () => {
  const harness = createHarness({ pendingKnown: false, quitChoice: 'return' })
  openProject(harness, PROJECT_A, 'a1')
  const allowed = await harness.lifecycle.requestQuit()
  return {
    passed: allowed === false && harness.state.allowed === 0 && harness.state.exitStops.length === 0 && eventKinds(harness).includes('quit.confirm'),
    expect: ['清单未知仍然询问', '返回等待不退出'],
    actual: { allowed, events: eventKinds(harness), quitAllowed: harness.state.allowed },
  }
})

group('stop-failure', '停止过程抛错时不退出，保留诊断并恢复派发', async () => {
  const harness = createHarness({
    operations: [{ operationId: 'op-exti-1', projectRoot: PROJECT_A, phase: 'running', kind: 'build' }],
    quitChoice: 'stop',
  })
  openProject(harness, PROJECT_A, 'a1')
  harness.state.stopThrows = true
  const allowed = await harness.lifecycle.requestQuit()
  return {
    passed: allowed === false && harness.state.allowed === 0
      && harness.state.events.some(event => event.kind === 'quit.blocked' && event.detail?.reason === 'stop-failed')
      && harness.state.dialogs.length === 1 && harness.state.endShutdownCalls === 1,
    expect: ['不放行', '记录 stop-failed', '留下诊断', '恢复派发'],
    actual: { allowed, events: eventKinds(harness), endShutdownCalls: harness.state.endShutdownCalls },
  }
})

group('recheck-return', '首次清单为空、复查出现等待项、选返回：endShutdown 恢复派发', async () => {
  const harness = createHarness({ quitChoice: 'return' })
  openProject(harness, PROJECT_A, 'a1')
  harness.state.pendingQueue = [
    { known: true, items: [] },
    { known: true, items: [{ operationId: 'op-late', projectRoot: PROJECT_A, phase: 'queued', kind: 'build' }] },
  ]
  const allowed = await harness.lifecycle.requestQuit()
  return {
    passed: allowed === false && harness.state.shutdownCalls === 1 && harness.state.endShutdownCalls === 1
      && harness.state.exitStops.length === 0 && harness.state.allowed === 0
      && eventKinds(harness).at(-1) === 'quit.return',
    expect: ['初空关闸口', '复查出项后确认', '返回后恢复派发', '不停止、不退出'],
    actual: { allowed, shutdownCalls: harness.state.shutdownCalls, endShutdownCalls: harness.state.endShutdownCalls, events: eventKinds(harness) },
  }
})

group('workspace-switch', '切换工程后窗口归属更新，旧工程操作仍能列出', async () => {
  const harness = createHarness({
    operations: [{ operationId: 'op-old', projectRoot: PROJECT_A, phase: 'running', kind: 'build' }],
    allOperations: [
      { operationId: 'op-old', projectRoot: PROJECT_A, phase: 'running', kind: 'build' },
      { operationId: 'op-new', projectRoot: PROJECT_B, phase: 'running', kind: 'build' },
    ],
    quitChoice: 'stop',
  })
  openProject(harness, PROJECT_A, 'a1')
  const moved = harness.lifecycle.moveWindowToProject('win-a1', PROJECT_B)
  const knownRoots = harness.registry.knownProjectRoots()
  const allowed = await harness.lifecycle.requestQuit()
  return {
    passed: moved.focused === false
      && harness.registry.projectRootForWindow('win-a1') === resolve(PROJECT_B)
      && knownRoots.some(root => samePath(root, PROJECT_A))
      && allowed === true
      && JSON.stringify(harness.state.exitStops[0]) === JSON.stringify(['op-old', 'op-new'])
      && harness.state.pendingRequests.includes('all'),
    expect: ['窗口归属改为新工程', '旧工程仍在已知清单', '退出用全机清单并停掉两个工程的操作'],
    actual: { moved, knownRoots, exitStops: harness.state.exitStops, pendingRequests: harness.state.pendingRequests, allowed },
  }
})

group('submit-flow', '页面只提交配置+修订：伪造参数被拒，解析参数与 operationId 走通提交 → 关窗 → 首页 → 退出', async () => {
  const { parseBuildSubmission } = await import(new URL('../apps/desktop/lib/build-submission.js', import.meta.url).href)
  const { projectIdForRoot } = await import(new URL('../apps/desktop/lib/pending-sources.js', import.meta.url).href)
  // 页面引用的是已登记工程配置；本探针只验证提交边界，不解析本机工具。
  const config = {
    schemaVersion: 1,
    displayName: 'probe',
    defaultBuildConfigId: 'gcc-make',
    buildConfigs: [{ id: 'gcc-make', revision: 1, displayName: 'GCC', entryType: 'makefile', entryPath: 'EIDE/Makefile', workdir: 'EIDE', target: 'all', toolchain: 'gcc' }],
    fileDigest: 'a'.repeat(64),
  }
  const context = {
    projectId: projectIdForRoot(PROJECT_A),
    sessionId: 'session-a',
    sessionTier: 'workspace_write',
    config,
  }
  const spoofed = parseBuildSubmission({ configId: 'gcc-make', revision: 1, requestId: 'req-flow', executable: 'C:/evil.exe' }, context)
  const stale = parseBuildSubmission({ configId: 'gcc-make', revision: 2, requestId: 'req-flow' }, context)
  const accepted = parseBuildSubmission({ configId: 'gcc-make', revision: 1, requestId: 'req-flow' }, context)
  if (!accepted.ok) throw new Error(`accepted submission rejected: ${accepted.error}`)
  const submitted = { operationId: 'op-flow-1', projectId: accepted.value.projectId, lifecycle: 'awaiting_confirmation' }

  const harness = createHarness({
    operations: [{ operationId: submitted.operationId, projectRoot: PROJECT_A, phase: 'running', kind: 'build' }],
    quitChoice: 'stop',
  })
  openProject(harness, PROJECT_A, 'a1')
  const mark = harness.state.events.length
  const closed = await harness.lifecycle.closeProjectWindow('win-a1', PROJECT_A)
  const closeEvents = kindsSince(harness, mark)
  const homeOperations = harness.state.homeModel.at(-1)?.projects.flatMap(project => project.operations.map(operation => operation.operationId)) ?? []
  const quitMark = harness.state.events.length
  const allowed = await harness.lifecycle.requestQuit()
  const quitEvents = kindsSince(harness, quitMark)

  return {
    passed: !spoofed.ok && /unsupported field/.test(spoofed.error)
      && !stale.ok && /stale/.test(stale.error)
      && accepted.value.buildConfigId === 'gcc-make'
      && accepted.value.buildConfigRevision === 1
      && closed === 'closed'
      && homeOperations.includes('op-flow-1')
      && allowed === true
      && JSON.stringify(harness.state.exitStops[0]) === JSON.stringify(['op-flow-1'])
      && quitEvents.includes('quit.allowed'),
    expect: [
      '页面自带 executable/args 被拒（unsupported field）',
      '修订不符被拒（revision）',
      '执行参数由登记配置解析',
      '同一 operationId 走通关窗 → 首页 → 退出清单',
    ],
    actual: { spoofed, stale, resolved: { buildConfigId: accepted.value.buildConfigId, revision: accepted.value.buildConfigRevision }, submitted, closeEvents, homeOperations, exitStops: harness.state.exitStops, quitEvents },
  }
})

group('stop-becomes-unknown', '停止期间变成 unknown 且无释放证据：退出必须被拦住', async () => {
  const harness = createHarness({
    operations: [{ operationId: 'op-1', projectRoot: PROJECT_A, phase: 'running', kind: 'build' }],
    quitChoice: 'stop',
  })
  openProject(harness, PROJECT_A, 'a1')
  // 模拟主进程：停止动作让记录落盘为 unknown；释放复核读的是停止后的最新清单。
  harness.state.stopHook = async () => {
    harness.state.operations = [{ operationId: 'op-1', projectRoot: PROJECT_A, phase: 'unknown', kind: 'build' }]
  }
  harness.state.evidenceFn = () => ({
    jobsActive: 0,
    hostRunning: true,
    known: true,
    unresolved: harness.state.operations.filter(item => item.phase === 'unknown').map(item => item.operationId),
  })
  const allowed = await harness.lifecycle.requestQuit()
  return {
    passed: allowed === false && harness.state.allowed === 0
      && eventKinds(harness).includes('quit.blocked')
      && (harness.state.dialogs.at(-1)?.detail ?? '').includes('op-1'),
    expect: ['停止后读最新状态发现 unknown', '不放行退出', '诊断带出 operationId'],
    actual: { allowed, operations: harness.state.operations, dialogs: harness.state.dialogs, events: eventKinds(harness) },
  }
})

group('cancel-ownership', '审批无法取消时整体拒绝：同工程构建保持运行', async () => {
  const { planProjectCancellation } = await import(new URL('../apps/desktop/lib/project-cancel.js', import.meta.url).href)
  const items = [
    { operationId: 'op-build', projectRoot: PROJECT_A, phase: 'running', kind: 'build' },
    { operationId: 'approval:ap-1', projectRoot: PROJECT_A, phase: 'awaiting_approval', kind: 'approval' },
  ]
  const plan = planProjectCancellation(items, { workspaceRoot: PROJECT_A, turn: undefined })
  const executed = []
  // 只有校验通过才执行停止；校验失败时构建保持运行。
  if (plan.ok) executed.push(...plan.builds.map(item => item.operationId))
  const otherProject = planProjectCancellation([{ operationId: 'op-b', projectRoot: PROJECT_B, phase: 'running', kind: 'build' }], { workspaceRoot: PROJECT_A, turn: undefined })
  return {
    passed: plan.ok === false && plan.reason === 'approval' && executed.length === 0
      && otherProject.ok === false && otherProject.reason === 'other-project',
    expect: ['审批项先被识别，构建不进入停止清单', '其他工程的项被拒绝'],
    actual: { plan, executed, otherProject },
  }
})

group('release-pending-not-starved', '200 条已释放历史 unknown 不遮住更早的未释放项', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { OperationStore } = await import(new URL('../apps/operation-host/lib/store.js', import.meta.url).href)
  const root = mkdtempSync(join(tmpdir(), 'shell-lifecycle-store-'))
  let store
  try {
    store = OperationStore.open(join(root, 'operations.sqlite'))
    const now = new Date().toISOString()
    // 派发意图 + 「结果未知」是保持占用的唯一路径；释放必须走核实记录。
    const markUnknown = operationId => {
      store.beginDispatch({
        operationId,
        plan: { operationId, steps: [] },
        planDigest: 'f'.repeat(64),
        assessment: {},
        runToken: `run-${operationId}`,
        now,
      })
      return store.settleUnknown(operationId, { reason: 'host-lost', now })
    }
    const oldest = store.createOperation({ projectId: 'project-old', sessionId: 's', requestId: 'old', entry: 'page' }, now).record
    markUnknown(oldest.operationId)
    for (let index = 0; index < 200; index += 1) {
      const record = store.createOperation({
        projectId: `project-${index}`, sessionId: 's', requestId: `r-${index}`, entry: 'page',
      }, now).record
      markUnknown(record.operationId)
      store.recordRecoveryVerification({
        operationId: record.operationId,
        evidence: 'job-active-processes:0',
        decidedBy: { kind: 'user', id: 'probe' },
        now,
      })
    }
    const pending = store.listPendingOperations(undefined)
    return {
      passed: pending.length === 1 && pending[0]?.operationId === oldest.operationId,
      expect: ['默认分页下仍返回那条更早的未释放项', '已释放历史记录不占位'],
      actual: { pending: pending.map(record => record.operationId), releasedHistorical: 200 },
    }
  } finally {
    try { store?.close() } catch {}
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})
group('pending-merge', '构建与 Agent 清单合并：任一路未知都不能当成空清单', async () => {
  const { mergePendingSources, projectIdForRoot } = await import(new URL('../apps/desktop/lib/pending-sources.js', import.meta.url).href)
  const build = { operationId: 'op-1', projectRoot: PROJECT_A, phase: 'running', kind: 'build' }
  const agent = { operationId: 'agent:run-1', projectRoot: PROJECT_A, phase: 'running', kind: 'agent' }
  const both = mergePendingSources([{ known: true, items: [build] }, { known: true, items: [agent] }])
  const unknown = mergePendingSources([{ known: true, items: [] }, { known: false, items: [] }])
  const id = projectIdForRoot(PROJECT_A)
  return {
    passed: both.items.length === 2 && unknown.known === false && unknown.items.length === 0
      && id.startsWith('proj-') && projectIdForRoot(PROJECT_A.toLowerCase()) === id,
    expect: ['两类来源合并', '任一路未知则整体未知', '工程 ID 稳定'],
    actual: { both, unknown, projectId: id },
  }
})

group('windows-all-closed', '窗口全部关闭时恢复首页，不无条件退出', async () => {
  const harness = createHarness()
  await harness.lifecycle.windowsAllClosed()
  return {
    passed: harness.state.homeCalls === 1 && harness.state.allowed === 0
      && JSON.stringify(eventKinds(harness)) === JSON.stringify(['windows.all-closed', 'home.ensure.start', 'home.ensure.ok']),
    expect: ['恢复首页一次', '不放行退出'],
    actual: { homeCalls: harness.state.homeCalls, quitAllowed: harness.state.allowed, events: eventKinds(harness) },
  }
})

const results = []
for (const entry of GROUPS) {
  const directory = join(evidenceRoot, entry.name)
  mkdirSync(directory, { recursive: true })
  activeHarness = undefined
  const outcome = await entry.run()
  const record = { group: entry.name, description: entry.description, passed: outcome.passed, expect: outcome.expect, actual: outcome.actual }
  writeFileSync(join(directory, 'result.json'), JSON.stringify(record, null, 2))
  const events = activeHarness?.state.events
  if (events !== undefined) writeFileSync(join(directory, 'events.jsonl'), events.map(event => JSON.stringify(event)).join('\n') + (events.length > 0 ? '\n' : ''))
  results.push(record)
  console.log(`${outcome.passed ? 'ok  ' : 'FAIL'} ${entry.name}${outcome.passed ? '' : ` :: ${JSON.stringify(outcome.actual).slice(0, 400)}`}`)
}

writeFileSync(join(evidenceRoot, 'summary.json'), JSON.stringify({
  generatedAt: new Date().toISOString(),
  total: results.length,
  passed: results.filter(result => result.passed).length,
  limitation: '主进程当前只持有一个 client 与 workspaceRoot：登记表支持多工程，双工程判例在 shell-lifecycle 层验证分流语义。',
  groups: results.map(result => ({ group: result.group, passed: result.passed, expect: result.expect })),
}, null, 2))

const failed = results.filter(result => !result.passed)
if (failed.length > 0) {
  console.error(`\n${failed.length}/${results.length} 组偏离预期：${failed.map(result => result.group).join('、')}`)
  console.error(`证据目录：${evidenceRoot}`)
  process.exit(1)
}
console.log(`\n全部 ${results.length} 组达到预期。证据目录：${evidenceRoot}`)
