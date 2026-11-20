import { describe, expect, it, vi } from 'vitest'
import { confirmJobRelease, releaseForApplicationExit, releaseForProjectClose } from '../src/operation-release.ts'
import { OperationJobRegistry } from '../src/operation-job-registry.ts'
import { ProjectWindowRegistry } from '../src/project-window-registry.ts'
import { ShellLifecycle, type PendingOperation, type PendingSnapshot } from '../src/shell-lifecycle.ts'

const A = 'D:/Work/A'
const B = 'D:/Work/B'
const BUILD: PendingOperation = { operationId: 'op-a', kind: 'build', projectRoot: A, phase: 'running' }
const AGENT: PendingOperation = { operationId: 'agent:run', kind: 'agent', projectRoot: A, phase: 'running' }
const EMPTY: PendingSnapshot = { known: true, items: [] }

function shellFixture(items: readonly PendingOperation[]) {
  let pending: PendingSnapshot = EMPTY
  let codingDown = false
  let operationsRunning = true
  const retainedJobs = vi.fn<() => string[]>(() => [])
  const readProjectPending = vi.fn(async (_root: string) => pending)
  const readBuildPending = vi.fn(async () => pending)
  const shutdownCoding = vi.fn(async () => { codingDown = true })
  const shutdownOperations = vi.fn(async () => { operationsRunning = false })
  const stopProject = vi.fn(async (_items: readonly PendingOperation[]) => { pending = EMPTY })
  const stopOperations = vi.fn(async (_items: readonly PendingOperation[]) => undefined)
  const allowed = vi.fn()
  const windows = new ProjectWindowRegistry()
  const shell = new ShellLifecycle({
    windows,
    ensureHome: async () => true,
    confirmProjectWindowClose: async () => 'stop',
    listProjectPending: async () => ({ known: true, items }),
    listAllPending: async () => {
      if (codingDown) throw new Error('Coding Host already stopped')
      return { known: true, items }
    },
    stopProjectOperations: stopProject,
    stopOperations,
    projectReleaseEvidence: (root, confirmed) => releaseForProjectClose(root, confirmed, { readProjectPending, retainedJobs, timeoutMs: 0 }),
    exitReleaseEvidence: () => releaseForApplicationExit({
      readPending: readBuildPending, retainedJobs, shutdownCoding, shutdownOperations, operationsRunning: () => operationsRunning, timeoutMs: 0,
    }),
    confirmQuit: async () => 'stop',
    closeWindow: () => undefined,
    focusWindow: () => undefined,
    allowQuit: allowed,
  })
  return { shell, windows, allowed, readProjectPending, readBuildPending, retainedJobs, shutdownCoding, shutdownOperations, stopProject, stopOperations,
    setPending: (snapshot: PendingSnapshot) => { pending = snapshot } }
}

describe('主进程生命周期使用的释放核对', () => {
  it('停止并关闭 A 后，B 的 Job 留在全局登记中，两个 Host 均继续运行', async () => {
    const f = shellFixture([BUILD, AGENT])
    f.retainedJobs.mockReturnValue(['op-b'])
    f.shell.openProjectWindow(A, 'a')
    f.shell.openProjectWindow(B, 'b')
    expect(await f.shell.closeProjectWindow('a', A)).toBe('closed')
    expect(f.stopProject).toHaveBeenCalledWith([BUILD, AGENT])
    expect(f.readProjectPending).toHaveBeenCalledWith(A)
    expect(f.windows.projectRootForWindow('b')).toBeDefined()
    expect(f.retainedJobs()).toEqual(['op-b'])
    expect(f.readBuildPending).not.toHaveBeenCalled()
    expect(f.shutdownCoding).not.toHaveBeenCalled()
    expect(f.shutdownOperations).not.toHaveBeenCalled()
  })

  it('退出读取停止后的构建记录，再根据 Coding Host 停机结果放行', async () => {
    const f = shellFixture([BUILD, AGENT])
    f.setPending({ known: true, items: [BUILD] })
    f.stopOperations.mockImplementationOnce(async () => { f.setPending(EMPTY) })
    expect(await f.shell.requestQuit()).toBe(true)
    expect(f.allowed).toHaveBeenCalledOnce()
    expect(f.stopOperations.mock.invocationCallOrder[0]).toBeLessThan(f.readBuildPending.mock.invocationCallOrder[0]!)
    expect(f.readBuildPending.mock.invocationCallOrder[0]).toBeLessThan(f.shutdownCoding.mock.invocationCallOrder[0]!)
  })

  it('退出后置查询失败时，即使原清单为空也保留应用', async () => {
    const f = shellFixture([])
    f.setPending({ known: false, items: [] })
    expect(await f.shell.requestQuit()).toBe(false)
    expect(f.allowed).not.toHaveBeenCalled()
    expect(f.shutdownCoding).not.toHaveBeenCalled()
    expect(f.shutdownOperations).not.toHaveBeenCalled()
  })

  it('停止后扫描全局清单，其他工程的释放未知仍拦住退出', async () => {
    const f = shellFixture([BUILD])
    f.setPending({ known: true, items: [{ ...BUILD, operationId: 'op-b', projectRoot: B, phase: 'unknown' }] })
    expect(await f.shell.requestQuit()).toBe(false)
    expect(f.shutdownOperations).not.toHaveBeenCalled()
  })

  it('Coding Host 停机失败后仍保留操作 Host，可在恢复后重试', async () => {
    const f = shellFixture([AGENT])
    f.shutdownCoding.mockRejectedValueOnce(new Error('shutdown failed'))
    expect(await f.shell.requestQuit()).toBe(false)
    expect(f.shutdownOperations).not.toHaveBeenCalled()
    expect(await f.shell.requestQuit()).toBe(true)
  })
})

describe('原 Job 的释放证据', () => {
  it('没有原 Job 或仍有进程时不写释放证据，归零后可核对', async () => {
    const activeProcessCount = vi.fn(() => 1)
    const close = vi.fn()
    const jobs = new OperationJobRegistry({ activeProcessCount, close, terminate: () => undefined })
    const persist = vi.fn(async (_evidence: string) => undefined)
    await expect(confirmJobRelease(jobs, 'op-a', persist)).rejects.toThrow(/unavailable/)
    jobs.adopt('op-a', '4')
    await expect(confirmJobRelease(jobs, 'op-a', persist)).rejects.toThrow(/still running/)
    expect(persist).not.toHaveBeenCalled()
    activeProcessCount.mockReturnValue(0)
    persist.mockRejectedValueOnce(new Error('SQLite unavailable'))
    await expect(confirmJobRelease(jobs, 'op-a', persist)).rejects.toThrow(/SQLite/)
    expect(close).not.toHaveBeenCalled()
    await expect(confirmJobRelease(jobs, 'op-a', persist)).resolves.toBe('job-active-processes:0')
    expect(jobs.has('op-a')).toBe(false)
  })
})
