import type { HardwareViews } from '../../src/hardware-views-contract.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cachedHardwareView, hardwareProjectUi, loadHardwareProjectView, resetHardwareProjectStoreForTests,
  updateHardwareProjectFilters, updateHardwareProjectTab,
} from '../src/mcu/hardware-project-store'

const root = 'C:\\work\\demo'
const otherRoot = 'C:\\work\\other'

function view(part: string): HardwareViews {
  return {
    source: 'project',
    projectRoot: root,
    device: { part, package: 'LQFP48' },
    pack: { skillId: 'kb-demo', version: '0.1.0', fingerprint: `sha256:${'a'.repeat(64)}`, distribution: 'local_only' },
  } as unknown as HardwareViews
}

function stubHardware(projectViews: (root: string) => Promise<HardwareViews>) {
  vi.stubGlobal('window', { mcuDesktop: { mcu: { hardware: { projectViews } } } })
}

describe('hardware project store', () => {
  beforeEach(() => {
    resetHardwareProjectStoreForTests()
    vi.unstubAllGlobals()
  })

  it('reuses a hardware view for the same project revision', async () => {
    const projectViews = vi.fn(async () => view('DEMO-1'))
    stubHardware(projectViews)

    await loadHardwareProjectView(root, 'sha256:one')
    await expect(loadHardwareProjectView(root, 'sha256:one')).resolves.toMatchObject({ device: { part: 'DEMO-1' } })

    expect(projectViews).toHaveBeenCalledOnce()
    expect(cachedHardwareView(root, 'sha256:one')).toBeDefined()
  })

  it('loads a new view after the project lock or details revision changes', async () => {
    const projectViews = vi.fn()
      .mockResolvedValueOnce(view('DEMO-1'))
      .mockResolvedValueOnce(view('DEMO-2'))
    stubHardware(projectViews)

    await loadHardwareProjectView(root, 'sha256:one')
    await expect(loadHardwareProjectView(root, 'sha256:two')).resolves.toMatchObject({ device: { part: 'DEMO-2' } })

    expect(projectViews).toHaveBeenCalledTimes(2)
    expect(cachedHardwareView(root, 'sha256:one')).toBeUndefined()
    expect(cachedHardwareView(root, 'sha256:two')).toBeDefined()
  })

  it('does not cache a stale response after a newer revision is requested', async () => {
    let resolveOld!: (value: HardwareViews) => void
    const projectViews = vi.fn()
      .mockImplementationOnce(() => new Promise<HardwareViews>(resolve => { resolveOld = resolve }))
      .mockResolvedValueOnce(view('DEMO-2'))
    stubHardware(projectViews)

    const oldLoad = loadHardwareProjectView(root, 'sha256:one')
    await expect(loadHardwareProjectView(root, 'sha256:two')).resolves.toMatchObject({ device: { part: 'DEMO-2' } })
    resolveOld(view('DEMO-1'))
    await expect(oldLoad).rejects.toThrow(/已过期/u)

    expect(cachedHardwareView(root, 'sha256:one')).toBeUndefined()
    expect(cachedHardwareView(root, 'sha256:two')).toBeDefined()
  })

  it('clears a stale request so returning to the old revision starts a new read', async () => {
    let resolveOld!: (value: HardwareViews) => void
    const projectViews = vi.fn()
      .mockImplementationOnce(() => new Promise<HardwareViews>(resolve => { resolveOld = resolve }))
      .mockResolvedValueOnce(view('DEMO-2'))
      .mockResolvedValueOnce(view('DEMO-1-fresh'))
    stubHardware(projectViews)

    const oldLoad = loadHardwareProjectView(root, 'sha256:one')
    await loadHardwareProjectView(root, 'sha256:two')
    resolveOld(view('DEMO-1'))
    await expect(oldLoad).rejects.toThrow(/已过期/u)
    await expect(loadHardwareProjectView(root, 'sha256:one')).resolves.toMatchObject({ device: { part: 'DEMO-1-fresh' } })
    expect(projectViews).toHaveBeenCalledTimes(3)
  })

  it('starts a new read when switching back to A while the first A is still pending', async () => {
    let resolveOld!: (value: HardwareViews) => void
    const projectViews = vi.fn()
      .mockImplementationOnce(() => new Promise<HardwareViews>(resolve => { resolveOld = resolve }))
      .mockResolvedValueOnce(view('DEMO-2'))
      .mockResolvedValueOnce(view('DEMO-1-fresh'))
    stubHardware(projectViews)

    const oldLoad = loadHardwareProjectView(root, 'sha256:one')
    await loadHardwareProjectView(root, 'sha256:two')
    await expect(loadHardwareProjectView(root, 'sha256:one')).resolves.toMatchObject({ device: { part: 'DEMO-1-fresh' } })
    resolveOld(view('DEMO-1-old'))
    await expect(oldLoad).rejects.toThrow(/已过期/u)
    expect(projectViews).toHaveBeenCalledTimes(3)
  })

  it('clears a failed request so the same revision can retry', async () => {
    const projectViews = vi.fn()
      .mockResolvedValueOnce({ ...view('DEMO-1'), projectRoot: otherRoot })
      .mockResolvedValueOnce(view('DEMO-1'))
    stubHardware(projectViews)

    await expect(loadHardwareProjectView(root, 'sha256:one')).rejects.toThrow(/不属于当前工程/u)
    await expect(loadHardwareProjectView(root, 'sha256:one')).resolves.toMatchObject({ device: { part: 'DEMO-1' } })
    expect(projectViews).toHaveBeenCalledTimes(2)
  })

  it('keeps pin filters and the active tab per project across remounts', () => {
    const first = updateHardwareProjectFilters(root, { query: 'PA9', signal: 'USART1_TX' })
    const second = updateHardwareProjectTab(root, 'clock')

    expect(first).toMatchObject({ query: 'PA9', signal: 'USART1_TX' })
    expect(second).toMatchObject({ query: 'PA9', signal: 'USART1_TX', tab: 'clock' })
    expect(hardwareProjectUi(root)).toMatchObject({ query: 'PA9', signal: 'USART1_TX', tab: 'clock' })
    expect(hardwareProjectUi(otherRoot)).toEqual({ query: '', signal: '', tab: 'pins' })
  })

  it('rejects a hardware receipt for another project', async () => {
    stubHardware(async () => ({ ...view('DEMO-1'), projectRoot: otherRoot }))
    await expect(loadHardwareProjectView(root, 'sha256:one')).rejects.toThrow(/不属于当前工程/u)
  })
})
