import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KnowledgeSkillStore } from '@agent-desktop/desktop-host/knowledge'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerBoardImportIpc } from '../src/board-import/ipc.js'
import { loadBoardNetlist, loadBoardReport, reviewBoardImport } from '../src/board-import/preview.js'
import type { BoardImportDraft } from '../src/board-import/preview-contract.js'
import { readProjectDetailsSnapshot } from '../src/project-config.js'

const roots: string[] = []
const netlist = [
  'PROTEL NETLIST 2.0',
  '[', 'DESIGNATOR', 'U18', 'FOOTPRINT', 'LQFP-64_X', 'PARTTYPE', 'PY32F072x', 'DESCRIPTION', 'LQFP64', ']',
  '[', 'DESIGNATOR', 'U15', 'FOOTPRINT', 'LQFP-48_X', 'PARTTYPE', 'PY32F403x', 'DESCRIPTION', 'LQFP48', ']',
  '(', 'GND', 'U18-1', 'U15-1', ')',
].join('\n')
const report = (from: string, file = 'board.NET') => [
  'Output: Protel2 Netlist', 'Type  : Protel2Netlist', `From  : ${from}`, `   Generated File[${file}]`,
].join('\n')

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mcu-board-preview-'))
  roots.push(root)
  const config = join(root, 'mcustudio.json')
  const net = join(root, 'board.NET')
  const reportPath = join(root, 'Status Report.Txt')
  const mcu = { part: 'PY32F072R1BT7-E', packageName: 'LQFP64' }
  writeFileSync(config, JSON.stringify({ schemaVersion: 1, hardware: mcu }))
  writeFileSync(net, netlist)
  writeFileSync(join(root, 'first.uvprojx'), '<Project><Targets><Target><TargetName>Debug</TargetName><TargetOption><TargetCommonOption><Device>PY32F072R1BT7-E</Device></TargetCommonOption></TargetOption></Target></Targets></Project>')
  writeFileSync(join(root, 'second.uvprojx'), '<Project><Targets><Target><TargetName>Debug</TargetName><TargetOption><TargetCommonOption><Device>PY32F403C1T6</Device></TargetCommonOption></TargetOption></Target></Targets></Project>')
  writeFileSync(join(root, 'demo.ewp'), '<project><configuration><name>Debug &amp; trace</name><settings><data><option><name>OGChipSelectEditMenu</name><state>PY32F072R1BT7-E\\tPuya</state></option></data></settings></configuration></project>')
  const store = new KnowledgeSkillStore({ root: join(root, 'knowledge') })
  const source = await loadBoardNetlist(net)
  const ctx = { projectRoot: root, detailsRevision: readProjectDetailsSnapshot(root).detailsRevision! }
  const input = {
    ...ctx, componentRef: 'U18', target: { path: 'first.uvprojx', toolchain: 'MDK-ARM', selector: 'Debug' },
    boardName: 'START', boardRevision: 'V2', scopeConfirmed: false,
  }
  const loadReport = async (text: string) => {
    writeFileSync(reportPath, text)
    return loadBoardReport(reportPath, source.fileName)
  }
  return { root, config, net, reportPath, source, store, input, mcu, loadReport }
}

function ipcFixture(projectRoot: string, store: KnowledgeSkillStore) {
  const handlers = new Map<string, Parameters<Electron.IpcMain['handle']>[1]>()
  const pick = vi.fn<() => Promise<string | null>>()
  let activeRoot = projectRoot
  const sender = { sender: {} } as unknown as Electron.IpcMainInvokeEvent
  registerBoardImportIpc({ handle: (name, listener) => { handlers.set(name, listener) } }, {
    isFrame: () => true, projectRoot: () => activeRoot, store: () => store, pick,
  })
  return {
    pick,
    switchTo: (root: string) => { activeRoot = root },
    invoke: async (name: string, input: unknown, event = sender) => handlers.get(`desktop:board-import-${name}`)!(event, input),
  }
}

describe('board import preview', () => {
  it('requires scope evidence and pre-fills only confirmed engineering hardware', async () => {
    const { source, store, input, mcu } = await fixture()
    const preview = reviewBoardImport(source, undefined, input, store)
    expect(preview).toMatchObject({
      scope: 'unknown', hardware: mcu, ready: false, connections: { status: 'ready' },
    })
    expect(preview.targets).toEqual(expect.arrayContaining([
      { ...input.target, part: mcu.part },
      { ...input.target, path: 'second.uvprojx', part: 'PY32F403C1T6' },
      { path: 'demo.ewp', toolchain: 'IAR', selector: 'Debug & trace', part: mcu.part },
    ]))
    expect(reviewBoardImport(source, undefined, { ...input, scopeConfirmed: true }, store))
      .toMatchObject({ scope: 'project', scopeBasis: 'user-confirmed', ready: true })
  })

  it.each([
    ['Document [Main.SchDoc]', 'board.NET', 'document'],
    ['Project [Starter.PrjPcb]', 'another.NET', 'unknown'],
  ] as const)('keeps %s report with %s from approving the preview', async (from, fileName, scope) => {
    const { source, store, input, loadReport } = await fixture()
    const exportReport = await loadReport(report(from, fileName))
    expect(reviewBoardImport(source, exportReport, { ...input, scopeConfirmed: true }, store))
      .toMatchObject({ scope, ready: false })
  })

  it('requires the user to pair a matching project report with this export', async () => {
    const { source, store, input, loadReport } = await fixture()
    const exportReport = await loadReport(report('Project [Starter.PrjPcb]'))
    expect(reviewBoardImport(source, exportReport, input, store)).toMatchObject({ scope: 'unknown', ready: false })
    expect(reviewBoardImport(source, exportReport, { ...input, scopeConfirmed: true }, store))
      .toMatchObject({ scope: 'project', scopeBasis: 'project-report', ready: true })
  })

  it('keeps the selected component visible but blocks conflicting packages and removed targets', async () => {
    const { source, store, input, root } = await fixture()
    const confirmed = { ...input, scopeConfirmed: true }
    const wrongRef = reviewBoardImport(source, undefined, { ...confirmed, componentRef: 'U15' }, store)
    expect(wrongRef).toMatchObject({
      ready: false, componentProblem: expect.stringContaining('LQFP48'),
      connections: { status: 'ready', component: { ref: 'U15' }, knowledge: { status: 'unavailable' } },
    })
    expect(reviewBoardImport(source, undefined, { ...confirmed, componentRef: 'U99' }, store).ready).toBe(false)
    expect(reviewBoardImport(source, undefined, {
      ...confirmed, target: { ...input.target, path: 'second.uvprojx' },
    }, store)).toMatchObject({ ready: false, targetProblem: expect.stringContaining('PY32F403C1T6') })
    writeFileSync(join(root, input.target.path), '<Project><Targets><Target><TargetName>Release</TargetName></Target></Targets></Project>')
    expect(reviewBoardImport(source, undefined, confirmed, store)).toMatchObject({
      ready: false, targetProblem: expect.stringContaining('构建目标'),
    })
  })

  it('keeps a draft after picker cancellation, isolates its window, and discards it when closed', async () => {
    const { root, store, net, input, config } = await fixture()
    const before = readFileSync(config)
    const ipc = ipcFixture(root, store)
    ipc.pick.mockResolvedValueOnce(net).mockResolvedValueOnce(null)
    const selected = await ipc.invoke('pick', input) as BoardImportDraft
    expect(selected).toMatchObject({ projectRoot: root, fileName: 'board.NET', review: { ready: false } })
    expect(await ipc.invoke('pick', input)).toBeNull()
    const confirmed = { ...input, id: selected.id, scopeConfirmed: true, confirm: true }
    await expect(ipc.invoke('review', confirmed, { sender: {} } as Electron.IpcMainInvokeEvent)).rejects.toThrow(/已失效/u)
    await expect(ipc.invoke('review', confirmed)).resolves.toMatchObject({ ready: true })
    expect(readFileSync(config)).toEqual(before)
    await ipc.invoke('discard', confirmed)
    await expect(ipc.invoke('review', confirmed)).rejects.toThrow(/已失效/u)
  })

  it('revalidates the active project after the picker returns', async () => {
    const { root, store, net, input } = await fixture()
    const ipc = ipcFixture(root, store)
    ipc.pick.mockImplementationOnce(async () => {
      ipc.switchTo(join(root, 'other-project'))
      return net
    })
    await expect(ipc.invoke('pick', input)).rejects.toThrow(/工程已切换/u)
  })

  it('keeps an attached single-document report when the same export is picked again', async () => {
    const { root, store, net, input, loadReport, reportPath } = await fixture()
    await loadReport(report('Document [Main.SchDoc]'))
    const ipc = ipcFixture(root, store)
    ipc.pick.mockResolvedValueOnce(net).mockResolvedValueOnce(reportPath).mockResolvedValueOnce(net)
    const selected = await ipc.invoke('pick', input) as BoardImportDraft
    await ipc.invoke('report', { ...input, id: selected.id, remove: false })
    await expect(ipc.invoke('report', { ...input, id: selected.id, remove: true })).rejects.toThrow(/单页导出/u)
    const reselected = await ipc.invoke('pick', input) as BoardImportDraft
    expect(reselected.review).toMatchObject({ scope: 'document', ready: false })
    await expect(ipc.invoke('review', {
      ...input, id: reselected.id, scopeConfirmed: true, confirm: true,
    })).rejects.toThrow(/确认条件/u)
  })

  it('keeps the parsed netlist when the existing engineering target is confirmed or changes', async () => {
    const { source, store, input, config, net } = await fixture()
    const before = readFileSync(config)
    writeFileSync(config, '{}')
    expect(() => reviewBoardImport(source, undefined, input, store)).toThrow(/已变更/u)
    const latest = () => ({ ...input, detailsRevision: readProjectDetailsSnapshot(input.projectRoot).detailsRevision!, scopeConfirmed: true })
    expect(reviewBoardImport(source, undefined, latest(), store)).toMatchObject({
      hardware: null, ready: false, connections: { status: 'ready' },
    })
    writeFileSync(config, before)
    rmSync(net)
    expect(reviewBoardImport(source, undefined, latest(), store)).toMatchObject({ ready: true })
    expect(readFileSync(config)).toEqual(before)
  })
})

const realBoard = process.env['MCUSTUDIO_TEST_PUYA_ALTIUM_DIR']
it.skipIf(realBoard === undefined)('checks the original Puya project report against its Protel2 export', async () => {
  const directory = join(realBoard!, 'Project Outputs for PY32F072R1xT_START')
  const source = await loadBoardNetlist(join(directory, 'PY32F072R1xT_START.NET'))
  const exportReport = await loadBoardReport(join(directory, 'Status Report.Txt'), source.fileName)
  const { input, store } = await fixture()
  expect(exportReport.scope).toBe('project')
  const preview = reviewBoardImport(source, exportReport, { ...input, scopeConfirmed: true }, store)
  expect(preview).toMatchObject({ scopeBasis: 'project-report', ready: true })
  expect(preview.connections).toMatchObject({ status: 'ready', component: { ref: 'U18', partType: 'PY32F072x' } })
  expect(reviewBoardImport(source, exportReport, {
    ...input, componentRef: 'U15', scopeConfirmed: true,
  }, store)).toMatchObject({ ready: false, componentProblem: expect.stringContaining('LQFP48') })
})
