import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { boardDigest, loadBoardNetlist, loadBoardReport } from '@mcustudio/board'
import { KnowledgeSkillStore } from '@mcustudio/desktop-host/knowledge'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readProjectBoard } from '../../agent-host/src/board/project-board.js'
import { projectSkillDigest } from '../../agent-host/src/knowledge/project-skills.js'
import { buildPuyaKnowledgeSource } from '../../agent-host/tests/fixtures/studio-resources.js'
import { registerBoardImportIpc } from '../src/board-import/ipc.js'
import { reviewBoardImport } from '../src/board-import/preview.js'
import { readSessionBoardSource } from '../src/board-import/session-source.js'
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

function bindSeriesProfile(setup: Awaited<ReturnType<typeof fixture>>, profile?: string) {
  const pack = buildPuyaKnowledgeSource(false, true, profile)
  roots.push(pack)
  const entry = setup.store.install(pack)
  writeFileSync(setup.config, JSON.stringify({ schemaVersion: 1, hardware: setup.mcu,
    knowledgeSkills: [{ skillId: entry.skillId, version: entry.version, contentFingerprint: entry.contentFingerprint }],
  }))
  return {
    entry,
    input: { ...setup.input, detailsRevision: readProjectDetailsSnapshot(setup.root).detailsRevision! },
  }
}

function ipcFixture(projectRoot: string, store: KnowledgeSkillStore, sessionSource?: Parameters<typeof registerBoardImportIpc>[1]['sessionSource']) {
  const handlers = new Map<string, Parameters<Electron.IpcMain['handle']>[1]>()
  const pick = vi.fn<() => Promise<string | null>>()
  let activeRoot = projectRoot
  let writable = true
  const sender = { sender: {} } as unknown as Electron.IpcMainInvokeEvent
  registerBoardImportIpc({ handle: (name, listener) => { handlers.set(name, listener) } }, {
    isFrame: () => true, canSave: () => writable, projectRoot: () => activeRoot, store: () => store, pick,
    ...(sessionSource === undefined ? {} : { sessionSource }),
  })
  return {
    pick,
    switchTo: (root: string) => { activeRoot = root },
    makeReadOnly: () => { writable = false },
    invoke: async (name: string, input: unknown, event = sender) => handlers.get(`desktop:board-import-${name}`)!(event, input),
  }
}

describe('board import preview', () => {
  it('reuses the session snapshot for confirmation without a picker or source file', async () => {
    const { root, store, net, source, input } = await fixture()
    const chunk = { fileName: source.fileName, sha256: source.sha256, size: source.bytes.length, base64: source.bytes.toString('base64') }
    const read = vi.fn(async () => chunk)
    let current = true
    const ipc = ipcFixture(root, store, async () => ({ source: await readSessionBoardSource(read), isCurrent: () => current }))
    rmSync(net)
    const original = await ipc.invoke('session', { ...input, id: 'chat-preview', context: {} }) as BoardImportDraft
    expect(original).toMatchObject({ fileName: source.fileName, sha256: source.sha256, netCount: 1, suggestedComponentRef: 'U18' })
    expect(ipc.pick).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledExactlyOnceWith(0)
    const fields = { ...input, id: original.id, scopeConfirmed: true }
    const review = await ipc.invoke('review', { ...fields, confirm: false }) as { previewToken: string }
    expect(review.previewToken).toBeDefined()
    current = false
    await expect(ipc.invoke('review', { ...fields, confirm: true, previewToken: review.previewToken })).rejects.toThrow(/已失效/u)
    expect(readProjectBoard(root)).toEqual({ status: 'unbound' })
    current = true
    const result = await ipc.invoke('review', { ...fields, confirm: true, previewToken: review.previewToken }) as { saved: { snapshotId: string } }
    expect(readFileSync(join(root, '.mcustudio', 'boards', result.saved.snapshotId, 'source.net'))).toEqual(source.bytes)
    expect(ipc.pick).not.toHaveBeenCalled()
    await expect(readSessionBoardSource(async () => ({ ...chunk, sha256: '0'.repeat(64) }))).rejects.toThrow(/摘要不一致/u)
  })

  it('binds session confirmation to its exact proposal and keeps saving behind an explicit, current review', async () => {
    const { root, store, source, input, mcu, config } = await fixture()
    const first = { ...input, target: { ...input.target, part: mcu.part }, id: 'first-proposal' }
    let proposal = first
    let writable = true
    const ipc = ipcFixture(root, store, async (_event, _context, _id, _root, proposalId) => ({
      source, proposal, isCurrent: () => proposal.id === proposalId, canSave: () => writable,
    }))
    const open = (proposalId: string) => ipc.invoke('session', { ...input, id: 'chat-preview', context: {}, proposalId }) as Promise<BoardImportDraft>
    const old = await open(first.id)
    const oldFields = { ...first, id: old.id, scopeConfirmed: true }
    const oldReview = await ipc.invoke('review', { ...oldFields, confirm: false })
    expect(oldReview).toMatchObject({ ready: true, previewToken: expect.any(String) })
    proposal = { ...first, id: 'next-proposal', boardRevision: 'V3' }
    await expect(ipc.invoke('review', { ...oldFields, confirm: true, previewToken: oldReview.previewToken })).rejects.toThrow(/已失效/u)
    await expect(open(first.id)).rejects.toThrow(/已切换/u)
    const current = await open(proposal.id)
    await ipc.invoke('discard', { projectRoot: root, id: old.id })
    const fields = { ...proposal, id: current.id }
    await expect(ipc.invoke('review', { ...fields, boardName: 'modified', confirm: false })).rejects.toThrow(/提案不一致/u)
    await expect(ipc.invoke('review', { ...fields, target: input.target, confirm: false })).rejects.toThrow(/提案不一致/u)
    expect(await ipc.invoke('review', { ...fields, confirm: false })).toMatchObject({ ready: false })
    const review = await ipc.invoke('review', { ...fields, scopeConfirmed: true, confirm: false })
    const save = { ...fields, scopeConfirmed: true, confirm: true, previewToken: review.previewToken }
    expect(review).toMatchObject({ ready: true, previewToken: expect.any(String) })
    await expect(ipc.invoke('review', { ...save, previewToken: undefined })).rejects.toThrow(/预览已变更/u)
    writable = false
    await expect(ipc.invoke('review', save)).rejects.toThrow(/只读或处于计划模式/u)
    writable = true
    await ipc.invoke('discard', fields)
    await expect(ipc.invoke('review', save)).rejects.toThrow(/已失效/u)
    expect(readProjectBoard(root)).toEqual({ status: 'unbound' })
    const fresh = { ...fields, id: (await open(proposal.id)).id, scopeConfirmed: true }
    const freshReview = await ipc.invoke('review', { ...fresh, confirm: false })
    const before = readFileSync(config)
    writeFileSync(config, Buffer.concat([before, Buffer.from('\n')]))
    await expect(ipc.invoke('review', { ...fresh, confirm: true, previewToken: freshReview.previewToken })).rejects.toThrow(/工程配置已变更/u)
    writeFileSync(config, before)
    const saved = await ipc.invoke('review', { ...fresh, confirm: true, previewToken: freshReview.previewToken })
    expect(saved).toMatchObject({ saved: { name: 'START', revision: 'V3', componentRef: 'U18', target: first.target } })
    expect(readProjectBoard(root)).toMatchObject({ status: 'ready', binding: saved.saved })
    expect(ipc.pick).not.toHaveBeenCalled()
  })

  it('notifies the session only after its proposal draft is saved', async () => {
    const { root, store, source, input, mcu } = await fixture()
    const proposal = { ...input, id: 'proposal', target: { ...input.target, part: mcu.part } }
    const saved = vi.fn()
    const ipc = ipcFixture(root, store, async () => ({ source, proposal, isCurrent: () => true, saved }))
    const draft = await ipc.invoke('session', { ...input, id: 'preview', context: {}, proposalId: proposal.id }) as BoardImportDraft
    const fields = { ...proposal, id: draft.id, scopeConfirmed: true }
    const review = await ipc.invoke('review', { ...fields, confirm: false }) as { previewToken: string }
    await expect(ipc.invoke('review', { ...fields, confirm: true, previewToken: undefined })).rejects.toThrow(/预览已变更/u)
    expect(saved).not.toHaveBeenCalled()
    const result = await ipc.invoke('review', { ...fields, confirm: true, previewToken: review.previewToken })
    expect(result).toMatchObject({ saved: { name: 'START', revision: 'V2', componentRef: 'U18' } })
    expect(saved).toHaveBeenCalledExactlyOnceWith({ name: 'START', revision: 'V2', componentRef: 'U18' })
    expect(readProjectBoard(root)).toMatchObject({ status: 'ready', binding: { name: 'START', revision: 'V2' } })
  })

  it('notifies the session after a preview-only draft is saved', async () => {
    const { root, store, source, input } = await fixture()
    const saved = vi.fn()
    const ipc = ipcFixture(root, store, async () => ({ source, isCurrent: () => true, saved }))
    const draft = await ipc.invoke('session', { ...input, id: 'preview', context: {} }) as BoardImportDraft
    const fields = { ...input, id: draft.id, scopeConfirmed: true }
    const review = await ipc.invoke('review', { ...fields, confirm: false }) as { previewToken: string }
    expect(saved).not.toHaveBeenCalled()
    const result = await ipc.invoke('review', { ...fields, confirm: true, previewToken: review.previewToken })
    expect(result).toMatchObject({ saved: { name: 'START', revision: 'V2', componentRef: 'U18' } })
    expect(saved).toHaveBeenCalledExactlyOnceWith({ name: 'START', revision: 'V2', componentRef: 'U18' })
  })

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

  it('blocks an outstanding session confirmation when the manual import finds single-sheet evidence for the same netlist', async () => {
    const { root, store, source, input, mcu, net, reportPath } = await fixture()
    const proposal = { ...input, id: 'proposal', target: { ...input.target, part: mcu.part } }
    const ipc = ipcFixture(root, store, async () => ({ source, proposal, isCurrent: () => true }))
    const draft = await ipc.invoke('session', { ...input, id: 'preview', context: {}, proposalId: proposal.id }) as BoardImportDraft
    const fields = { ...proposal, id: draft.id, scopeConfirmed: true }
    const preview = await ipc.invoke('review', { ...fields, confirm: false })
    expect(preview.ready).toBe(true)
    ipc.pick.mockResolvedValueOnce(net).mockResolvedValueOnce(reportPath)
    const manual = await ipc.invoke('pick', input) as BoardImportDraft
    writeFileSync(reportPath, report('Document [Main.SchDoc]'))
    await ipc.invoke('report', { ...input, id: manual.id, remove: false })
    expect(await ipc.invoke('review', { ...fields, confirm: false })).toMatchObject({ scope: 'document', ready: false })
    await expect(ipc.invoke('review', { ...fields, confirm: true, previewToken: preview.previewToken })).rejects.toThrow(/确认条件已变更/u)
    expect(readProjectBoard(root)).toEqual({ status: 'unbound' })
  })

  it('keeps a reopened confirmation usable when the discarded view’s source arrives later', async () => {
    const { root, store, source, input, mcu } = await fixture()
    const proposal = { ...input, id: 'proposal', target: { ...input.target, part: mcu.part } }
    const sessionSource = { source, proposal, isCurrent: () => true }
    let release!: (value: typeof sessionSource) => void
    const stalled = new Promise<typeof sessionSource>(resolve => { release = resolve })
    const read = vi.fn().mockReturnValueOnce(stalled).mockResolvedValueOnce(sessionSource)
    const ipc = ipcFixture(root, store, read)
    const open = { ...input, id: 'preview', context: {}, proposalId: proposal.id }
    const beforeReopen = ipc.invoke('session', open)
    const reopened = await ipc.invoke('session', open) as BoardImportDraft
    release(sessionSource)
    await expect(beforeReopen).rejects.toThrow(/预览已切换/u)
    const fields = { ...proposal, id: reopened.id, scopeConfirmed: true }
    expect(await ipc.invoke('review', { ...fields, confirm: false })).toMatchObject({ ready: true })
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

  it('saves and reopens a board when the locked series profile maps the Keil device to the confirmed part and package', async () => {
    const setup = await fixture()
    const { input } = bindSeriesProfile(setup)
    const entryPath = join(setup.root, input.target.path)
    writeFileSync(entryPath, readFileSync(entryPath, 'utf8').replace(setup.mcu.part, 'PY32F072ExB'))
    const ipc = ipcFixture(setup.root, setup.store)
    ipc.pick.mockResolvedValueOnce(setup.net)
    const draft = await ipc.invoke('pick', input) as BoardImportDraft
    const fields = { ...input, id: draft.id, scopeConfirmed: true }
    const review = await ipc.invoke('review', { ...fields, confirm: false }) as { ready: boolean, previewToken?: string }
    expect(review).toMatchObject({ ready: true, previewToken: expect.any(String) })
    await ipc.invoke('review', { ...fields, confirm: true, previewToken: review.previewToken })
    expect(readProjectBoard(setup.root)).toMatchObject({
      status: 'ready', binding: { ...setup.mcu, target: { ...input.target, part: 'PY32F072ExB' } },
    })
  })

  it('uses another vendor’s locked profile with the same contract and accepts a generic footprint symbol', async () => {
    const setup = await fixture()
    const vendor = 'fixturevendor'
    const series = 'FV32F103'
    const part = 'FV32F103RBT6'
    const device = 'FV32F103xB'
    const mcu = { part, packageName: 'LQFP64' }
    const skillId = 'kb-mcu-fixturevendor-fv32f103'
    const pack = mkdtempSync(join(tmpdir(), 'mcu-vendor-board-pack-'))
    roots.push(pack)
    const files = Object.entries({
      'SKILL.md': `---\nname: ${skillId}\ndescription: Synthetic board-import profile.\n---\n# Fixture\n`,
      [`references/knowledge/project/profiles/${series}.json`]: JSON.stringify({
        profileFormat: 'mcu-project-profile/1', series, parts: { [part]: { package: mcu.packageName, device } },
      }),
    }).map(([path, content]) => {
      const file = join(pack, path)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, content)
      return { path, bytes: Buffer.byteLength(content), sha256: boardDigest(content) }
    })
    const manifest = {
      format: 'mcustudio-knowledge-skill/0.1', skill_id: skillId, package_id: 'fixturevendor.fv32f103', version: '1.0.0',
      title: 'Synthetic vendor profile', domain: 'mcu', vendor, subject: 'fv32f103',
      target: { kind: 'mcu-series', vendor, series, parts: [part] }, entry: 'SKILL.md', capabilities: ['usart'], files,
      license: 'MIT', distribution: 'distributable',
    }
    writeFileSync(join(pack, 'manifest.json'), JSON.stringify({ ...manifest, content_fingerprint: projectSkillDigest(manifest) }))
    const pin = setup.store.install(pack)
    const build = join(setup.root, setup.input.target.path)
    writeFileSync(build, readFileSync(build, 'utf8').replace(setup.mcu.part, device))
    writeFileSync(setup.net, netlist.replace('PY32F072x', 'LQFP64'))
    const source = await loadBoardNetlist(setup.net)
    const fields = () => ({ ...setup.input, detailsRevision: readProjectDetailsSnapshot(setup.root).detailsRevision!, scopeConfirmed: true })
    writeFileSync(setup.config, JSON.stringify({ schemaVersion: 1, hardware: mcu }))
    expect(reviewBoardImport(source, undefined, fields(), setup.store)).toMatchObject({ ready: false, targetProblem: expect.stringContaining(device) })
    writeFileSync(setup.config, JSON.stringify({ schemaVersion: 1, hardware: mcu,
      knowledgeSkills: [{ skillId: pin.skillId, version: pin.version, contentFingerprint: pin.contentFingerprint }],
    }))
    const ipc = ipcFixture(setup.root, setup.store)
    ipc.pick.mockResolvedValueOnce(setup.net)
    const draft = await ipc.invoke('pick', fields()) as BoardImportDraft
    const review = await ipc.invoke('review', { ...fields(), id: draft.id, confirm: false })
    expect(review).toMatchObject({ ready: true, selectedTarget: { part: device } })
    await ipc.invoke('review', { ...fields(), id: draft.id, confirm: true, previewToken: review.previewToken })
    expect(readProjectBoard(setup.root)).toMatchObject({ status: 'ready', binding: { ...mcu, target: { part: device } } })
  })

  it.each(['no pack lock', 'wrong profile package', 'wrong device', 'changed profile bytes'] as const)(
    'rejects a build device alias with %s', async scenario => {
      const setup = await fixture()
      let input = setup.input
      if (scenario !== 'no pack lock') {
        const profile = scenario === 'wrong profile package' ? JSON.stringify({
          profileFormat: 'mcu-project-profile/1', series: 'PY32F072E',
          parts: { [setup.mcu.part]: { package: 'QFN48', device: 'PY32F072ExB' } },
        }) : undefined
        const bound = bindSeriesProfile(setup, profile)
        input = bound.input
        if (scenario === 'changed profile bytes') {
          const file = join(bound.entry.directory, 'references/knowledge/project/profiles/PY32F072E.json')
          writeFileSync(file, `${readFileSync(file, 'utf8')} `)
        }
      }
      const device = scenario === 'wrong device' ? 'PY32F403C1T6' : 'PY32F072ExB'
      const entry = join(setup.root, input.target.path)
      writeFileSync(entry, readFileSync(entry, 'utf8').replace(setup.mcu.part, device))
      expect(reviewBoardImport(setup.source, undefined, { ...input, scopeConfirmed: true }, setup.store))
        .toMatchObject({ ready: false, targetProblem: expect.stringContaining(device) })
    },
  )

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
    const entry = join(root, input.target.path)
    const original = readFileSync(entry, 'utf8')
    writeFileSync(entry, original.replace('PY32F072R1BT7-E', 'PY32F072x'))
    expect(reviewBoardImport(source, undefined, confirmed, store).ready).toBe(true)
    writeFileSync(entry, original.replace('PY32F072R1BT7-E', 'PY32F403x'))
    expect(reviewBoardImport(source, undefined, confirmed, store)).toMatchObject({ ready: false, targetProblem: expect.stringContaining('PY32F403x') })
    writeFileSync(entry, original.replace('</Targets>', '<Target><TargetName>Debug</TargetName></Target></Targets>'))
    expect(reviewBoardImport(source, undefined, confirmed, store)).toMatchObject({ ready: false, targetProblem: expect.stringContaining('构建目标') })
    writeFileSync(join(root, input.target.path), '<Project><Targets><Target><TargetName>Release</TargetName></Target></Targets></Project>')
    expect(reviewBoardImport(source, undefined, confirmed, store)).toMatchObject({
      ready: false, targetProblem: expect.stringContaining('构建目标'),
    })
  })

  it('rejects an explicitly different MCU at a same-package designator, including on the locked alias path', async () => {
    const setup = await fixture()
    const { input } = bindSeriesProfile(setup)
    writeFileSync(join(setup.root, input.target.path), readFileSync(join(setup.root, input.target.path), 'utf8')
      .replace(setup.mcu.part, 'PY32F072ExB'))
    writeFileSync(setup.net, netlist.replace('PY32F403x', 'STM32F103RBT6').replace('LQFP-48_X', 'LQFP-64_X'))
    const ipc = ipcFixture(setup.root, setup.store)
    ipc.pick.mockResolvedValueOnce(setup.net)
    const { id } = await ipc.invoke('pick', input) as BoardImportDraft
    const fields = { ...input, id, componentRef: 'U15', scopeConfirmed: true }
    expect(await ipc.invoke('review', { ...fields, confirm: false })).toMatchObject({
      ready: false, componentProblem: expect.stringContaining('STM32F103RBT6'),
    })
    await expect(ipc.invoke('review', { ...fields, confirm: true })).rejects.toThrow('板卡确认条件已变更')
  })

  it('keeps a draft after picker cancellation, isolates its window, and discards it when closed', async () => {
    const { root, store, net, input, config } = await fixture()
    const before = readFileSync(config)
    const ipc = ipcFixture(root, store)
    ipc.pick.mockResolvedValueOnce(net).mockResolvedValueOnce(null)
    const selected = await ipc.invoke('pick', input) as BoardImportDraft
    expect(selected).toMatchObject({ projectRoot: root, fileName: 'board.NET', review: { ready: false } })
    expect(await ipc.invoke('pick', input)).toBeNull()
    const confirmed = { ...input, id: selected.id, scopeConfirmed: true, confirm: false }
    await expect(ipc.invoke('review', confirmed, { sender: {} } as Electron.IpcMainInvokeEvent)).rejects.toThrow(/已失效/u)
    await expect(ipc.invoke('review', confirmed)).resolves.toMatchObject({ ready: true })
    expect(readFileSync(config)).toEqual(before)
    await ipc.invoke('discard', confirmed)
    await expect(ipc.invoke('review', confirmed)).rejects.toThrow(/已失效/u)
  })

  it('commits the reviewed bytes after the source disappears and rejects a stale reimport', async () => {
    const { root, store, input, config } = await fixture()
    const sourceDir = mkdtempSync(join(tmpdir(), 'mcu-board-source-'))
    roots.push(sourceDir)
    const net = join(sourceDir, 'board.NET')
    writeFileSync(net, netlist)
    writeFileSync(config, readFileSync(config, 'utf8').replace(/\}$/u, ',"future":9007199254740993}'))
    const context = () => ({ ...input, detailsRevision: readProjectDetailsSnapshot(root).detailsRevision! })
    const ipc = ipcFixture(root, store)
    const preview = async () => {
      ipc.pick.mockResolvedValueOnce(net)
      const selected = await ipc.invoke('pick', context()) as BoardImportDraft
      const fields = { ...context(), id: selected.id, scopeConfirmed: true }
      const review = await ipc.invoke('review', { ...fields, confirm: false }) as { previewToken: string; difference?: unknown }
      return { review, save: { ...fields, previewToken: review.previewToken, confirm: true } }
    }
    const first = await preview()
    rmSync(net)
    const result = await ipc.invoke('review', first.save) as { saved: { snapshotId: string } }
    expect(result).toMatchObject({ saved: { name: 'START', revision: 'V2', componentRef: 'U18' } })
    const original = join(root, '.mcustudio', 'boards', result.saved.snapshotId, 'source.net')
    expect(readFileSync(original, 'utf8')).toBe(netlist)
    expect(readFileSync(config, 'utf8')).toContain('9007199254740993')
    expect(readProjectBoard(root)).toMatchObject({ status: 'ready', binding: result.saved })

    writeFileSync(net, netlist.replace('U15-1', 'U15-2') + '\n(\nNEW\nU18-2\nU15-3\n)')
    const second = await preview()
    expect(second.review.difference).toMatchObject({ pins: [
      { physicalPin: '1', before: { netName: 'GND', peers: [{ ref: 'U15', pin: '1' }] },
        after: { netName: 'GND', peers: [{ ref: 'U15', pin: '2' }] } },
      { physicalPin: '2', before: null, after: { netName: 'NEW' } },
    ] })
    await expect(ipc.invoke('review', { ...second.save, boardRevision: 'unreviewed' })).rejects.toThrow(/预览已变更/u)
    const before = readFileSync(config, 'utf8')
    writeFileSync(config, `${before}\n`)
    await expect(ipc.invoke('review', second.save)).rejects.toThrow(/已变更/u)
    expect(readFileSync(config, 'utf8')).toBe(`${before}\n`)
    const third = await preview()
    await ipc.invoke('discard', third.save)
    await expect(ipc.invoke('review', third.save)).rejects.toThrow(/已失效/u)
    expect(readProjectBoard(root)).toMatchObject({ status: 'ready', binding: result.saved })
    const fourth = await preview()
    const updated = await ipc.invoke('review', fourth.save) as typeof result
    expect(updated.saved.snapshotId).not.toBe(result.saved.snapshotId)
    expect(readFileSync(original, 'utf8')).toBe(netlist)
    writeFileSync(net, netlist)
    const fifth = await preview()
    expect(fifth.review.difference).toMatchObject({ pins: expect.arrayContaining([{ physicalPin: '2', before: {
      netName: 'NEW', peers: [{ ref: 'U15', pin: '3' }],
    }, after: null }]) })
    ipc.makeReadOnly()
    await expect(ipc.invoke('review', fifth.save)).rejects.toThrow(/只读/u)
    expect(readProjectBoard(root)).toMatchObject({ status: 'ready', binding: updated.saved })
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
const realKnowledge = process.env['MCUSTUDIO_TEST_PUYA_KNOWLEDGE_ROOT']
it.skipIf(realBoard === undefined)('checks the original Puya project report against its Protel2 export', async () => {
  const directory = join(realBoard!, 'Project Outputs for PY32F072R1xT_START')
  const source = await loadBoardNetlist(join(directory, 'PY32F072R1xT_START.NET'))
  const exportReport = await loadBoardReport(join(directory, 'Status Report.Txt'), source.fileName)
  const setup = await fixture()
  const { root } = setup
  const store = realKnowledge === undefined ? setup.store : new KnowledgeSkillStore({ root: realKnowledge })
  const input = { ...setup.input }
  if (realKnowledge !== undefined) {
    const pin = store.get('kb-mcu-puya-py32f072e', '0.1.39')
    expect(pin).toBeDefined()
    writeFileSync(setup.config, JSON.stringify({ schemaVersion: 1, hardware: setup.mcu,
      knowledgeSkills: [{ skillId: pin!.skillId, version: pin!.version, contentFingerprint: pin!.contentFingerprint }],
    }))
    const build = join(root, input.target.path)
    writeFileSync(build, readFileSync(build, 'utf8').replace(setup.mcu.part, 'PY32F072ExB'))
    input.detailsRevision = readProjectDetailsSnapshot(root).detailsRevision!
  }
  expect(exportReport.scope).toBe('project')
  const preview = reviewBoardImport(source, exportReport, { ...input, scopeConfirmed: true }, store)
  expect(preview).toMatchObject({ scopeBasis: 'project-report', ready: true })
  expect(preview.connections).toMatchObject({ status: 'ready', component: { ref: 'U18', partType: 'PY32F072x' } })
  expect(reviewBoardImport(source, exportReport, {
    ...input, componentRef: 'U15', scopeConfirmed: true,
  }, store)).toMatchObject({ ready: false, componentProblem: expect.stringContaining('LQFP48') })
  const ipc = ipcFixture(root, store)
  ipc.pick.mockResolvedValueOnce(join(directory, 'PY32F072R1xT_START.NET')).mockResolvedValueOnce(join(directory, 'Status Report.Txt'))
  const draft = await ipc.invoke('pick', input) as BoardImportDraft
  await ipc.invoke('report', { ...input, id: draft.id, remove: false })
  const fields = { ...input, id: draft.id, scopeConfirmed: true }
  const review = await ipc.invoke('review', { ...fields, confirm: false }) as { previewToken: string }
  await ipc.invoke('review', { ...fields, confirm: true, previewToken: review.previewToken })
  const board = readProjectBoard(root)
  expect(board).toMatchObject({ status: 'ready', metadata: { scopeBasis: 'project-report', report: { sha256: exportReport.sha256 } },
    binding: { componentRef: 'U18', target: { part: realKnowledge === undefined ? setup.mcu.part : 'PY32F072ExB' } } })
})
