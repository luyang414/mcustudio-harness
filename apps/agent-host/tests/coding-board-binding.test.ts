import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()
const part = 'PY32F072R1BT7-E'
const target = { path: 'firmware.uvprojx', toolchain: 'MDK-ARM', selector: 'Debug', part }
const build = '<Project><Targets><Target><TargetName>Debug</TargetName><TargetOption><TargetCommonOption><Device>'
  + part + '</Device></TargetCommonOption></TargetOption></Target></Targets></Project>'
const snapshotId = '4aa725b6-f3a4-417f-a72c-c6fa5e127706'
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

it('parses a submitted netlist and retains its exact source for the active session', async () => {
  const root = fixture.temp()
  const outside = fixture.temp()
  const source = readFileSync(join(bind(outside), 'source.net'))
  const net = join(outside, 'START V2.NeT')
  writeFileSync(net, source)
  const requests: unknown[] = []
  const call = { id: 'preview-pin', name: 'mcu_netlist', arguments: { ref: 'U18', physicalPin: '16' } }
  const service = await fixture.open(root, [{ toolCalls: [call] }, { text: 'ok' }, { text: 'ok' }], { requests })
  await service.start()
  const text = `请解析网表 “${net}”`
  expect(await service.submitRequest({ text, requestId: 'preview', boardImportPath: net })).toMatchObject({ accepted: true })
  await vi.waitFor(() => expect(service.snapshot().runState).toBe('idle'))
  const draft = service.snapshot().coding?.boardImport
  expect(draft).toMatchObject({ status: 'ready', fileName: 'START V2.NeT', componentCount: 2, netCount: 1 })
  expect(JSON.stringify(requests[0])).toContain('START V2.NeT')
  expect(JSON.stringify(requests[1])).toContain('CN4')
  expect(JSON.stringify(requests[1])).toContain('UART_TX')
  rmSync(net)
  const chunk = service.boardImportChunk(draft!.id, 0)
  expect(chunk?.base64).toBe(source.toString('base64'))
  expect(await service.createSession('Other firmware session')).toBeDefined()
  expect(service.snapshot().coding?.boardImport).toBeUndefined()
  expect(service.boardImportChunk(draft!.id, 0)).toBeUndefined()
  // A file path that appears only in expanded reference content grants no read.
  writeFileSync(net, source)
  expect(await service.submitRequest({ requestId: 'reference', text: `引用会话的内容\n${net}` })).toMatchObject({ accepted: true })
  await vi.waitFor(() => expect(service.snapshot().runState).toBe('idle'))
  expect(service.snapshot().coding?.boardImport).toBeUndefined()
})

it('reports a malformed netlist without creating a board draft that can be saved', async () => {
  const root = fixture.temp()
  const file = join(root, 'invalid.NET')
  writeFileSync(file, 'not a Protel2 file')
  const service = await fixture.open(root, [{ text: 'ok' }])
  await service.start()
  expect(await service.submitRequest({ requestId: 'invalid-netlist', text: file, boardImportPath: file })).toMatchObject({ accepted: true })
  await vi.waitFor(() => expect(service.snapshot().runState).toBe('idle'))
  const draft = service.snapshot().coding?.boardImport
  expect(draft).toMatchObject({ status: 'error', fileName: 'invalid.NET', message: expect.stringContaining('Altium Protel2') })
  expect(service.boardImportChunk(draft!.id, 0)).toBeUndefined()
})

it('prepares the current netlist for in-session confirmation without saving it', async () => {
  const root = fixture.temp()
  const data = fixture.temp()
  const net = join(bind(data), 'source.net')
  writeFileSync(join(root, target.path), build)
  const config = join(root, 'mcustudio.json')
  writeFileSync(config, JSON.stringify({ schemaVersion: 1, hardware: { part, packageName: 'LQFP64' } }))
  const fields = { componentRef: 'U18', target, boardName: 'START', boardRevision: 'V2' }
  const requests: unknown[] = []
  const service = await fixture.open(root, [
    { text: 'parsed' },
    { toolCalls: [{ id: 'candidates', name: 'mcu_prepare_board_binding', arguments: {} }] },
    { toolCalls: [{ id: 'board-labels', name: 'ask_user', arguments: {
      questions: [{ id: 'board', text: '板卡名称和版本是什么？' }],
    } }] },
    { toolCalls: [{ id: 'prepare', name: 'mcu_prepare_board_binding', arguments: fields }] },
    { text: 'waiting for confirmation' },
    { toolCalls: [{ id: 'replace', name: 'mcu_prepare_board_binding', arguments: { ...fields, boardRevision: 'V3' } }] },
    { text: 'waiting for revised confirmation' },
  ], { requests })
  await service.start()
  expect(await service.submitRequest({ requestId: 'net', text: net, boardImportPath: net })).toMatchObject({ accepted: true })
  await vi.waitFor(() => expect(service.snapshot().runState).toBe('idle'))
  const bindingTurn = service.prompt('关联刚才的板卡')
  await vi.waitFor(() => expect(service.snapshot().coding?.questions?.[0]?.status).toBe('waiting'))
  const question = service.snapshot().coding!.questions![0]!
  expect(JSON.stringify(requests[2])).toContain(target.path)
  expect(service.snapshot().coding?.boardImport).not.toHaveProperty('bindingProposal')
  expect(await service.answerQuestion({ questionId: question.questionId, turnId: question.turnId, callId: question.callId,
    revision: question.revision, answers: [{ id: 'board', selected: [], custom: 'START / V2' }],
  })).toEqual({ accepted: true })
  await bindingTurn
  expect(JSON.stringify(requests[3])).toContain('START / V2')
  const preview = service.snapshot().coding?.boardImport
  expect(preview).toMatchObject({ status: 'ready', bindingProposal: {
    ...fields, detailsRevision: `sha256:${digest(readFileSync(config, 'utf8'))}`,
  } })
  await service.prompt('版本改为 V3')
  const replaced = service.snapshot().coding?.boardImport
  expect(replaced).toMatchObject({ id: preview?.id, bindingProposal: { ...fields, boardRevision: 'V3' } })
  expect(replaced?.status === 'ready' && replaced.bindingProposal?.id)
    .not.toBe(preview?.status === 'ready' && preview.bindingProposal?.id)
  expect(JSON.parse(readFileSync(config, 'utf8')).boardBinding).toBeUndefined()
  await service.createSession()
  expect(service.snapshot().coding?.boardImport).toBeUndefined()
})

it('cannot prepare a binding in plan mode or publish a designator missing from the parsed netlist', async () => {
  const root = fixture.temp()
  const net = join(bind(fixture.temp()), 'source.net')
  writeFileSync(join(root, target.path), build)
  writeFileSync(join(root, 'mcustudio.json'), JSON.stringify({ schemaVersion: 1, hardware: { part, packageName: 'LQFP64' } }))
  const prepare = (ref: string) => ({ id: 'prepare-' + ref, name: 'mcu_prepare_board_binding',
    arguments: { componentRef: ref, target, boardName: 'START', boardRevision: 'V2' } })
  const service = await fixture.open(root, [
    { text: 'parsed' },
    { toolCalls: [prepare('U99')] }, { text: 'unknown designator' },
    { toolCalls: [prepare('U18')] }, { text: 'plan only' },
  ])
  await service.start()
  expect(await service.submitRequest({ requestId: 'net', text: net, boardImportPath: net })).toMatchObject({ accepted: true })
  await vi.waitFor(() => expect(service.snapshot().runState).toBe('idle'))
  await service.prompt('准备关联 U99')
  expect(service.snapshot().coding?.boardImport).not.toHaveProperty('bindingProposal')
  expect(await service.setPlanMode(true)).toBe(true)
  await service.prompt('计划关联 U18')
  expect(service.snapshot().coding?.boardImport).not.toHaveProperty('bindingProposal')
  expect(JSON.parse(readFileSync(join(root, 'mcustudio.json'), 'utf8')).boardBinding).toBeUndefined()
})

function bind(root: string, id = snapshotId, net = 'UART_TX') {
  const directory = join(root, '.mcustudio', 'boards', id)
  mkdirSync(directory, { recursive: true })
  const source = [
    'PROTEL NETLIST 2.0',
    '[', 'DESIGNATOR', 'U18', 'FOOTPRINT', 'LQFP64', 'PARTTYPE', 'PY32F072x', 'DESCRIPTION', '', ']',
    '[', 'DESIGNATOR', 'CN4', 'FOOTPRINT', 'Header', 'PARTTYPE', 'Connector', 'DESCRIPTION', '', ']',
    '(', net, 'U18-16', 'CN4-16', ')',
  ].join('\n')
  const facts = JSON.stringify({
    format: 'protel2', encoding: 'utf-8',
    components: [
      { ref: 'U18', footprint: 'LQFP64', partType: 'PY32F072x', description: '', line: 2 },
      { ref: 'CN4', footprint: 'Header', partType: 'Connector', description: '', line: 12 },
    ],
    nets: [{ name: net, line: 23, endpoints: [{ ref: 'U18', pin: '16', details: '', line: 24 },
      { ref: 'CN4', pin: '16', details: '', line: 25 }] }],
  })
  const metadata = JSON.stringify({
    format: 'mcu-board-snapshot/1', parserVersion: 'protel2/1', eda: 'Altium Designer',
    edaVersion: null, exportEntry: null, exportOptions: null, assemblyVariant: null,
    netlistFormat: 'Protel2', exportScope: 'project', scopeBasis: 'user-confirmed',
    source: { fileName: 'board.NET', sha256: digest(source) }, factsSha256: digest(facts),
  })
  writeFileSync(join(directory, 'source.net'), source)
  writeFileSync(join(directory, 'netlist.json'), facts)
  writeFileSync(join(directory, 'metadata.json'), metadata)
  writeFileSync(join(root, 'mcustudio.json'), JSON.stringify({
    schemaVersion: 1, hardware: { part, packageName: 'LQFP64' }, project: { name: 'unrelated' },
    boardBinding: { name: 'START', revision: 'V2', part, packageName: 'LQFP64', target,
      componentRef: 'U18', snapshotId: id, fingerprint: digest(metadata) },
  }))
  return directory
}

it('loads the saved board in the next turn and a fresh session, scoped to the selected build entry', async () => {
  const root = fixture.temp()
  writeFileSync(join(root, target.path), build)
  writeFileSync(join(root, 'other.uvprojx'), build)
  const call = (id: string, path = target.path) => ({
    id, name: 'mcu_board', arguments: { path, toolchain: target.toolchain, selector: target.selector, physicalPin: '16' },
  })
  const requests: unknown[] = []
  const service = await fixture.open(root, [
    { text: 'ok' },
    { toolCalls: [call('same-session'), call('other-target', 'other.uvprojx')] }, { text: 'ok' },
    { toolCalls: [call('fresh-session')] }, { text: 'ok' },
    { toolCalls: [call('renamed-target')] }, { text: 'ok' },
    { toolCalls: [call('corrupt-snapshot')] }, { text: 'ok' },
  ], { requests })
  await service.start()
  await service.prompt('before board')
  expect(JSON.stringify(requests[0])).not.toContain(snapshotId)
  const directory = bind(root)
  await service.prompt('continue')
  expect(JSON.stringify(requests[1])).toContain(snapshotId)
  expect(JSON.stringify(requests[2])).toContain('UART_TX')
  expect(JSON.stringify(requests[2])).toContain('target-mismatch')
  expect(await service.createSession()).toBeTruthy()
  await service.prompt('inspect the same pin')
  expect(JSON.stringify(requests[3])).toContain(snapshotId)
  expect(JSON.stringify(requests[4])).toContain('UART_TX')
  writeFileSync(join(root, target.path), build.replace('Debug', 'Release'))
  await service.prompt('check applicability')
  expect(JSON.stringify(requests[6])).toContain('target-changed')
  writeFileSync(join(root, target.path), build)
  writeFileSync(join(directory, 'source.net'), 'modified')
  await service.prompt('check integrity')
  expect(JSON.stringify(requests[8])).toContain('snapshot-missing-or-invalid')
})

it('adopts a binding saved through the session card inside the running turn', async () => {
  const root = fixture.temp()
  const data = fixture.temp()
  const net = join(bind(data), 'source.net')
  writeFileSync(join(root, target.path), build)
  writeFileSync(join(root, 'mcustudio.json'), JSON.stringify({ schemaVersion: 1, hardware: { part, packageName: 'LQFP64' } }))
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const requests: unknown[] = []
  const boardCall = {
    id: 'after-session-save', name: 'mcu_board',
    arguments: { path: target.path, toolchain: target.toolchain, selector: target.selector, physicalPin: '16' },
  }
  const service = await fixture.open(root, [
    { text: 'parsed' },
    { toolCalls: [{ id: 'prepare', name: 'mcu_prepare_board_binding',
      arguments: { componentRef: 'U18', target, boardName: 'START', boardRevision: 'V2' } }] },
    { waitBeforeFinish: pending, toolCalls: [boardCall] },
    { text: 'ok' },
  ], { requests })
  await service.start()
  expect(await service.submitRequest({ requestId: 'net', text: net, boardImportPath: net })).toMatchObject({ accepted: true })
  await vi.waitFor(() => expect(service.snapshot().runState).toBe('idle'))
  const running = service.prompt('关联板卡')
  await vi.waitFor(() => expect(requests.length).toBe(3))
  const preview = service.snapshot().coding!.boardImport
  const proposalId = preview?.status === 'ready' ? preview.bindingProposal?.id : undefined
  expect(proposalId).toBeDefined()
  bind(root)
  expect(service.boardBindingSaved(preview!.id, { name: 'START', revision: 'V2', componentRef: 'U18' }, proposalId)).toBe(true)
  release()
  await running
  const saved = service.snapshot().coding?.boardImport
  expect(saved).toMatchObject({ id: preview?.id, savedBinding: { name: 'START', revision: 'V2', componentRef: 'U18' } })
  expect(saved).not.toHaveProperty('bindingProposal')
  expect(service.boardImportChunk(preview!.id, 0)).toBeDefined()
  // The running turn refreshed its board snapshot and no longer reports the pre-save unbound state.
  expect(JSON.stringify(requests[3])).toContain(snapshotId)
  expect(JSON.stringify(requests[3])).toContain('UART_TX')
  expect(JSON.stringify(requests[3])).not.toContain('unbound')
  expect(service.boardBindingSaved(preview!.id, { name: 'START', revision: 'V2', componentRef: 'U18' }, proposalId)).toBe(false)
})

it('adopts a binding saved through the session preview dialog inside the running turn', async () => {
  const root = fixture.temp()
  const data = fixture.temp()
  const net = join(bind(data), 'source.net')
  writeFileSync(join(root, target.path), build)
  writeFileSync(join(root, 'mcustudio.json'), JSON.stringify({ schemaVersion: 1, hardware: { part, packageName: 'LQFP64' } }))
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const requests: unknown[] = []
  const boardCall = {
    id: 'after-preview-save', name: 'mcu_board',
    arguments: { path: target.path, toolchain: target.toolchain, selector: target.selector, physicalPin: '16' },
  }
  const service = await fixture.open(root, [
    { text: 'parsed' },
    { waitBeforeFinish: pending, toolCalls: [boardCall] },
    { text: 'ok' },
  ], { requests })
  await service.start()
  expect(await service.submitRequest({ requestId: 'net', text: net, boardImportPath: net })).toMatchObject({ accepted: true })
  await vi.waitFor(() => expect(service.snapshot().runState).toBe('idle'))
  const running = service.prompt('inspect the board')
  await vi.waitFor(() => expect(requests.length).toBe(2))
  const preview = service.snapshot().coding!.boardImport
  expect(preview?.status).toBe('ready')
  bind(root)
  expect(service.boardBindingSaved(preview!.id, { name: 'START', revision: 'V2', componentRef: 'U18' })).toBe(true)
  release()
  await running
  expect(service.snapshot().coding?.boardImport).toMatchObject({
    id: preview?.id, savedBinding: { name: 'START', revision: 'V2', componentRef: 'U18' },
  })
  expect(service.boardBindingSaved('other-preview', { name: 'START', revision: 'V2', componentRef: 'U18' })).toBe(false)
  expect(JSON.stringify(requests[2])).toContain(snapshotId)
  expect(JSON.stringify(requests[2])).toContain('UART_TX')
  expect(JSON.stringify(requests[2])).not.toContain('unbound')
})

it('keeps the current turn on its captured snapshot when a replacement is published mid-request', async () => {
  const root = fixture.temp()
  writeFileSync(join(root, target.path), build)
  bind(root)
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  const requests: unknown[] = []
  const call = {
    id: 'after-reimport', name: 'mcu_board',
    arguments: { path: target.path, toolchain: target.toolchain, selector: target.selector, physicalPin: '16' },
  }
  const service = await fixture.open(root, [
    { waitBeforeFinish: pending, toolCalls: [call] }, { text: 'ok' }, { text: 'ok' },
  ], { requests })
  await service.start()
  const current = service.prompt('read pin 16')
  const replacement = '4aa725b6-f3a4-417f-a72c-c6fa5e127707'
  try {
    await vi.waitFor(() => expect(JSON.stringify(requests[0])).toContain(snapshotId))
    bind(root, replacement, 'NEW_TX')
  } finally {
    release()
  }
  await current
  expect(JSON.stringify(requests[1])).toContain('UART_TX')
  expect(JSON.stringify(requests[1])).not.toContain(replacement)
  await service.prompt('continue')
  expect(JSON.stringify(requests[2])).toContain(replacement)
})
