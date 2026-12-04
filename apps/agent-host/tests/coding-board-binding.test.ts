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
