import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { KnowledgeSkillStore, projectSkillDigest, type KnowledgeSkillPin } from '@agent-desktop/desktop-host/knowledge'
import { afterEach, describe, expect, it } from 'vitest'
import { parseAltiumProtel2 } from '../src/altium-protel2.js'
import { readBoardMcuConnections } from '../src/board-import/mcu-connections.js'

const part = 'DEMO-1'
const packageName = 'LQFP64'
const skillId = 'kb-mcu-demo-test'
const pinsPath = `references/knowledge/devices/${part}/pins.json`
const pins = [
  { number: 16, pad: 'PA2', port: 'PA', functions: [{ signal: 'USART2_TX', value: 'GPIO_AF1_USART2', af: 1 }] },
  { number: 17, pad: 'PA3', port: 'PA' },
  { number: 18, pad: 'NC' },
]
const netlist = parseAltiumProtel2(Buffer.from([
  'PROTEL NETLIST 2.0',
  '[', 'DESIGNATOR', 'U18', 'FOOTPRINT', 'QFP', 'PARTTYPE', 'MCU SERIES', 'DESCRIPTION', '', ']',
  '[', 'DESIGNATOR', 'J1', 'FOOTPRINT', '', 'PARTTYPE', '', 'DESCRIPTION', '', ']',
  '(', 'UNRELATED_LABEL', 'U18-16 MCU-TX Output', 'J1-1 Connector-1 Passive', ')',
  '(', 'PA2', 'U18-016', ')',
  '(', 'SINGLE', 'U18-17', ')',
].join('\n')))
const temporaryRoots: string[] = []

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function temporaryRoot() {
  const root = mkdtempSync(join(tmpdir(), 'board-mcu-connections-'))
  temporaryRoots.push(root)
  return root
}

function lock(root: string, pin: KnowledgeSkillPin, device = { part, packageName }, extra: KnowledgeSkillPin[] = []) {
  const { skillId, version, contentFingerprint } = pin
  writeFileSync(join(root, 'mcustudio.json'), JSON.stringify({
    schemaVersion: 1, hardware: device, knowledgeSkills: [{ skillId, version, contentFingerprint }, ...extra],
  }))
}

function fixture(pinRows: typeof pins | null = pins) {
  const root = temporaryRoot()
  const source = join(root, 'pack')
  const skill = `---\nname: ${skillId}\ndescription: Board import test MCU pin data.\n---\n`
  const contents = {
    'SKILL.md': skill,
    ...(pinRows === null ? {} : { [pinsPath]: JSON.stringify({ package: packageName, pins: pinRows }) }),
  }
  const files = Object.entries(contents).map(([path, bytes]) => {
    const destination = join(source, path)
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(destination, bytes)
    return { path, bytes: Buffer.byteLength(bytes), sha256: createHash('sha256').update(bytes).digest('hex') }
  })
  const manifest = {
    format: 'mcustudio-knowledge-skill/0.1',
    skill_id: skillId, package_id: 'demo.test', version: '0.1.0', title: 'Demo MCU',
    domain: 'mcu', vendor: 'demo', subject: 'test',
    target: { kind: 'mcu-device', vendor: 'demo', part },
    entry: 'SKILL.md', capabilities: ['usart'], license: 'Test fixture', distribution: 'local_only', files,
  }
  writeFileSync(join(source, 'manifest.json'), JSON.stringify({ ...manifest, content_fingerprint: projectSkillDigest(manifest) }))
  const store = new KnowledgeSkillStore({ root: join(root, 'knowledge') })
  const entry = store.install(source)
  lock(root, entry)
  return { root, store, entry }
}

describe('board MCU connections', () => {
  it('joins exact physical pins and preserves the separate sources', () => {
    const { root, store, entry } = fixture()
    const result = readBoardMcuConnections(netlist, 'U18', root, store)
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.component).toBe(netlist.components[0])
    expect(result.knowledge).toMatchObject({
      status: 'resolved', device: { part, package: packageName },
      pack: { skillId, version: entry.version, fingerprint: entry.contentFingerprint },
    })
    const row = (pin: string) => result.pins.find(row => row.physicalPin === pin)
    expect(row('16')).toEqual({
      physicalPin: '16',
      connection: { netName: 'UNRELATED_LABEL', netLine: netlist.nets[0]!.line, endpoint: netlist.nets[0]!.endpoints[0],
        peers: [netlist.nets[0]!.endpoints[1]] },
      mapping: { pad: 'PA2', port: 'PA', functions: pins[0]!.functions },
    })
    expect(row('016')).toMatchObject({ connection: { netName: 'PA2', peers: [] }, mapping: null })
    expect(row('17')).toMatchObject({ connection: { netName: 'SINGLE', peers: [] }, mapping: { pad: 'PA3' } })
    expect(row('18')).toEqual({ physicalPin: '18', connection: null, mapping: { pad: 'NC', functions: [] } })
  })

  it('requires the selected reference to exist in the export', () => {
    const { root, store } = fixture()
    expect(readBoardMcuConnections(netlist, 'U99', root, store)).toEqual({
      status: 'component-missing', ref: 'U99',
    })
  })

  it.each([
    ['wrong package', 'view_package_mismatch'],
    ['wrong part', 'view_part_mismatch'],
    ['unlocked', 'project_knowledge_unbound'],
    ['multiple MCU packs', 'project_mcu_skill_ambiguous'],
    ['wrong fingerprint', 'skill_unavailable'],
    ['missing version', 'skill_unavailable'],
    ['changed pin bytes', 'view_file_invalid'],
    ['missing pin data', 'view_file_missing'],
  ] as const)('keeps the exported facts with %s', (scenario, code) => {
    const { root, store, entry } = fixture(scenario === 'missing pin data' ? null : pins)
    if (scenario === 'wrong package') lock(root, entry, { part, packageName: 'LQFP48' })
    if (scenario === 'wrong part') lock(root, entry, { part: 'DEMO-2', packageName })
    if (scenario === 'unlocked') rmSync(join(root, 'mcustudio.json'))
    if (scenario === 'multiple MCU packs') lock(root, entry, undefined, [{ ...entry, skillId: 'kb-mcu-demo-other' }])
    if (scenario === 'wrong fingerprint') lock(root, { ...entry, contentFingerprint: `sha256:${'f'.repeat(64)}` })
    if (scenario === 'missing version') lock(root, { ...entry, version: '0.2.0' })
    if (scenario === 'changed pin bytes') {
      const file = join(entry.directory, pinsPath)
      writeFileSync(file, readFileSync(file, 'utf8').replace('PA2', 'PA9'))
    }
    expect(readBoardMcuConnections(netlist, 'U18', root, store)).toMatchObject({
      status: 'ready', knowledge: { status: 'unavailable', code },
      pins: [
        { physicalPin: '16', connection: { netName: 'UNRELATED_LABEL' }, mapping: null },
        { physicalPin: '016', connection: { netName: 'PA2' }, mapping: null },
        { physicalPin: '17', connection: { netName: 'SINGLE' }, mapping: null },
      ],
    })
  })

  it('leaves an ambiguous package pin unmapped while retaining other verified pins', () => {
    const { root, store } = fixture([...pins, { number: 16, pad: 'PB2', port: 'PB' }])
    const result = readBoardMcuConnections(netlist, 'U18', root, store)
    expect(result.status).toBe('ready')
    if (result.status !== 'ready') return
    expect(result.pins.find(row => row.physicalPin === '16')).toMatchObject({
      connection: { netName: 'UNRELATED_LABEL' }, mapping: null,
    })
    expect(result.pins.find(row => row.physicalPin === '17')).toMatchObject({
      mapping: { pad: 'PA3' },
    })
  })
})

const puyaHardware = process.env['MCUSTUDIO_TEST_PUYA_ALTIUM_DIR']
const puyaStoreRoot = process.env['MCUSTUDIO_TEST_PUYA_KNOWLEDGE_ROOT']

it.skipIf(!puyaHardware || !puyaStoreRoot)('maps four Puya START V2 connections with the locally installed package', () => {
  const store = new KnowledgeSkillStore({ root: puyaStoreRoot! })
  const entry = store.get('kb-mcu-puya-py32f072e', '0.1.39')
  expect(entry).toBeDefined()
  const root = temporaryRoot()
  lock(root, entry!, { part: 'PY32F072R1BT7-E', packageName: 'LQFP64' })
  const bytes = readFileSync(join(puyaHardware!, 'Project Outputs for PY32F072R1xT_START', 'PY32F072R1xT_START.NET'))
  const result = readBoardMcuConnections(parseAltiumProtel2(bytes), 'U18', root, store)
  expect(result.status).toBe('ready')
  if (result.status !== 'ready') return
  expect(result.knowledge).toMatchObject({ status: 'resolved', pack: { fingerprint: entry!.contentFingerprint } })
  for (const [pin, pad, peer, signal] of [
    ['16', 'PA2', 'CN4.16', 'USART2_TX'],
    ['17', 'PA3', 'CN4.17', 'USART2_RX'],
    ['42', 'PA9', 'CN5.23', 'USART1_TX'],
    ['43', 'PA10', 'CN5.22', 'USART1_RX'],
  ]) {
    const row = result.pins.find(row => row.physicalPin === pin)
    expect(row?.mapping?.pad).toBe(pad)
    expect(row?.connection?.netName).toBe(pad)
    expect(row?.connection?.peers.map(endpoint => `${endpoint.ref}.${endpoint.pin}`)).toEqual([peer])
    expect(row?.mapping?.functions.map(fn => fn.signal)).toContain(signal)
  }
})
