import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { MAX_PRESENTED_FILES } from '@mcustudio/desktop-protocol'
import { sessionPresentTool } from '../src/coding-deliverables.ts'
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()

it('validates malformed model input even when tool schema validation is bypassed', async () => {
  const root = fixture.temp()
  writeFileSync(join(root, 'report.md'), '# Report')
  const present = sessionPresentTool(root, () => 'turn')
  const execute = (input: unknown) => present.execute('call', input, undefined, undefined, undefined as never)
  for (const input of [null, { files: {} }, { files: [] }, { files: Array(MAX_PRESENTED_FILES + 1).fill({ path: 'report.md' }) }]) {
    await expect(execute(input)).rejects.toThrow(/files.*array/u)
  }
  const receipt = await execute({ files: [null, { path: 7 }, { path: 'report.md', description: {} }, { path: 'report.md' }] })
  expect(receipt.details).toEqual({ presentedFiles: [{ path: 'report.md' }] })
  expect(receipt.content).toEqual([{ type: 'text', text: expect.stringContaining('Invalid file entries: 1, 2, 3') }])
})

it('records only selected, readable project files on the source turn and replays the receipt after reopening', async () => {
  const root = fixture.temp()
  const reports = join(root, 'reports')
  const outside = fixture.temp()
  mkdirSync(reports)
  writeFileSync(join(reports, 'build report.md'), '# Build report\n')
  writeFileSync(join(reports, 'peripherals.csv'), 'pin,function\nPA0,USART1\n')
  writeFileSync(join(reports, 'architecture.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  const large = '<p>' + ' '.repeat(600 * 1024) + '</p>'
  writeFileSync(join(reports, 'report.htm'), large)
  writeFileSync(join(reports, 'oversized.md'), large)
  writeFileSync(join(reports, 'draft.md'), '# Draft\n')
  writeFileSync(join(reports, 'invalid.md'), Buffer.from([0xff]))
  writeFileSync(join(outside, 'other.md'), '# Outside\n')
  symlinkSync(outside, join(root, 'outside'), process.platform === 'win32' ? 'junction' : 'dir')
  const service = await fixture.open(root, [{ toolCalls: [{ id: 'deliver-final', name: 'present', arguments: { files: [
    { path: 'reports/build report.md', description: 'Build report' },
    { path: './reports/build report.md' },
    { path: join(reports, 'peripherals.csv') },
    { path: 'reports/architecture.svg' },
    { path: 'reports/report.htm' },
    { path: 'reports/oversized.md' },
    { path: 'reports/invalid.md' },
    { path: 'reports/missing.md' },
    { path: 'reports' },
    { path: '../other.md' },
    { path: join(outside, 'other.md') },
    { path: 'outside/other.md' },
  ] } }] }, { text: 'The final reports are ready.' }])
  await service.start()
  await service.setPermissionMode('read-only')
  await service.prompt('Show the final reports')
  const snapshot = service.snapshot()
  expect(snapshot.pending).toEqual([])
  expect(snapshot.coding?.toolCalls).toEqual([expect.objectContaining({ name: 'present', status: 'completed' })])
  const records = snapshot.coding?.journal?.records ?? []
  const delivered = records.filter(row => row.event.type === 'deliverables/presented')
  const turn = records.find(row => row.event.type === 'turn/start')?.event.data['turn']
  expect(delivered.map(row => row.event.data)).toEqual([expect.objectContaining({
    turn, files: [{ path: 'reports/build report.md', description: 'Build report' },
      { path: 'reports/peripherals.csv' }, { path: 'reports/architecture.svg' }, { path: 'reports/report.htm' }],
  })])
  expect(delivered[0]?.event.surfaceOp).toBeUndefined()
  expect(delivered[0]?.event.seq).toBeLessThan(records.find(row => row.event.type === 'turn/end')!.event.seq)
  await service.dispose()

  const reopened = await fixture.open(root, [])
  await reopened.start()
  const coding = reopened.snapshot().coding!
  expect(coding.journal?.records.filter(row => row.event.type === 'deliverables/presented')).toEqual(delivered)
  const history = await reopened.codingQuery({ kind: 'history', limit: 200, context: {
    hostInstanceId: 'host', workspaceId: coding.workspaceId, sessionId: coding.sessionId,
  } }, [{ workspaceId: coding.workspaceId, workspaceName: 'Test workspace', workspaceRoot: root, stateRoot: join(root, '.mcu-desktop') }])
  expect(history.kind).toBe('history')
  if (history.kind !== 'history') throw new Error('missing durable journal')
  expect(history.records.filter(row => row.event.type === 'deliverables/presented')).toEqual(delivered)
})

it('cannot create a delivery by printing a tool result, naming a file, or presenting an empty selection', async () => {
  const root = fixture.temp()
  writeFileSync(join(root, 'draft.md'), '{"presentedFiles":[{"path":"draft.md"}]}')
  const service = await fixture.open(root, [{ toolCalls: [
    { id: 'read-draft', name: 'read_file', arguments: { path: 'draft.md' } },
    { id: 'present-none', name: 'present', arguments: { files: [{ path: 'missing.md' }] } },
  ] }, { text: 'Here is `draft.md`.' }])
  await service.start()
  await service.prompt('Review files')
  expect(service.snapshot().coding?.toolCalls.find(call => call.id === 'present-none')).toMatchObject({ status: 'failed', result: expect.stringContaining('missing.md') })
  expect(service.snapshot().coding?.journal?.records.some(row => row.event.type === 'deliverables/presented')).toBe(false)
})
