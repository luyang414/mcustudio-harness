import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { collectKnowledgeEvidence } from '@mcustudio/desktop-protocol'
import { executeBoundKnowledgeQuery } from '../../agent-host/src/knowledge/bound-query.ts'
import { KnowledgeSkillStore } from '../../agent-host/src/knowledge/skill-store.ts'
import { readKnowledgeEvidence } from '../../agent-host/src/knowledge/source-tools.ts'
import { extractKnowledgeZip } from '../src/knowledge-zip.ts'
import { prepareKnowledgeSkillInstall } from '../src/knowledge-install.ts'
import { codingFixture } from '../../agent-host/tests/coding-fixture.ts'

const fixture = codingFixture()
const foundationZip = process.env['MCU_F040E_FOUNDATION_ZIP']

it.skipIf(foundationZip === undefined)('installs the F040E foundation ZIP and reads its bound Skill and facts', async () => {
  const preferences = fixture.temp()
  const store = new KnowledgeSkillStore({ root: join(preferences, 'knowledge') })
  const { directory } = extractKnowledgeZip(foundationZip!, join(fixture.temp(), 'unpacked'))
  const pending = prepareKnowledgeSkillInstall(store, directory)
  expect(pending.preview.capabilities).toEqual([])
  const installed = pending.install()
  const pin = {
    skillId: installed.skillId,
    version: installed.version,
    contentFingerprint: installed.contentFingerprint,
  }
  const parts = [
    ['PY32F040R1BT7-E', 'LQFP64', 42],
    ['PY32F040C1BT7-E', 'LQFP48', 30],
    ['PY32F040C18T7-E', 'LQFP48', 30],
    ['PY32F040C16T7-E', 'LQFP48', 30],
    ['PY32F040C1BU7-E', 'QFN48', 30],
    ['PY32F040K2BU7-E', 'QFN32', 22],
    ['PY32F040K3BU7-E', 'QFN32', 19],
  ] as const
  expect([...(pending.preview.parts ?? [])].sort()).toEqual(parts.map(([part]) => part).sort())
  const root = fixture.temp()
  const query = (device: string, packageName: string, request: Record<string, unknown>) => ({
    packageId: 'puya.py32f040e', packageVersion: pin.version, device, package: packageName, ...request,
  })
  for (const [part, packageName, pinNumber] of parts) {
    const read = (request: Record<string, unknown>) => executeBoundKnowledgeQuery({
      store, workspaceRoot: root,
      binding: {
        format: 'mcu-knowledge-snapshot/0.1', capturedAt: new Date().toISOString(), part, packageName, targets: [], skills: [pin],
      },
      pin, request: query(part, packageName, request), allowed: () => true,
    })
    expect(await read({ action: 'info' })).toMatchObject({ status: 'ok', data: { device: part, package: packageName } })
    expect(await read({ action: 'pin', pad: 'PA9' })).toMatchObject({ status: 'ok', data: { number: pinNumber } })
    expect(await read({ action: 'nvic', instance: 'USART1' })).toMatchObject({
      status: 'ok', data: [expect.objectContaining({ name: 'USART1_IRQn', number: 27 })],
    })
    expect(await read({ action: 'dma', instance: 'USART1', direction: 'TX' })).toMatchObject({
      status: 'ok', data: [expect.objectContaining({ request: 'USART1_WR', code: 8 })],
    })
  }

  const [part, packageName] = parts[0]
  writeFileSync(join(root, 'mcustudio.json'), JSON.stringify({
    schemaVersion: 1, hardware: { part, packageName }, knowledgeSkills: [pin],
  }))
  const tool = (id: string, name: string, args: Record<string, unknown>) => ({
    toolCalls: [{ id, name, arguments: args }],
  })
  const knowledge = (id: string, request: Record<string, unknown>) =>
    tool(id, 'knowledge_query', { skill: pin.skillId, request: query(part, packageName, request) })
  const service = await fixture.open(root, [
    tool('body', 'read_skill', { name: pin.skillId }),
    tool('reference', 'read_skill', { name: pin.skillId, path: 'references/query-contract.md' }),
    knowledge('pin', { action: 'pin', pad: 'PA9' }),
    knowledge('clock', { action: 'rcc', instance: 'USART1', clock: { values: {
      HSI_SRC: 16_000_000, PLL_SRC_SEL: 'HSI', PLL_MUL: 'PLLMUL3', SYSCLK_SEL: 'PLL', AHB_DIV: 'div2', APB_DIV: 'div4',
    } } }),
    knowledge('coverage', { action: 'coverage' }),
    knowledge('parameters', { action: 'parameters', instance: 'USART1' }),
    { text: 'done' },
  ], { env: { MCU_PREFERENCE_DIR: preferences } })
  await service.start()
  await service.prompt('读取工程锁定的 F040E 知识包')
  const result = (id: string) => {
    const block = service.snapshot().coding?.messages.flatMap(message => message.blocks)
      .find(entry => entry.type === 'tool-call' && entry.toolCallId === id)
    return block?.type === 'tool-call' ? block.result : undefined
  }
  expect(result('body')).toContain('PY32F040E')
  expect(result('reference')).toContain('knowledge_query')
  expect(result('pin')).toMatch(/"signal": "EVENTOUT",\s+"af": 7/u)
  expect(result('pin')).toMatch(/"signal": "SPI2_MISO",\s+"af": 8/u)
  expect(result('clock')).toContain('"frequencyHz": 6000000')
  expect(result('coverage')).toContain('"items": []')
  expect(result('parameters')).toContain('"status": "not_covered"')
}, 120_000)

const vcpZip = process.env['MCU_F040E_VCP_ZIP']

it.skipIf(foundationZip === undefined || vcpZip === undefined)('keeps installed foundation and USART1 VCP queries isolated', async () => {
  const workspaceRoot = fixture.temp()
  const preferences = fixture.temp()
  const store = new KnowledgeSkillStore({ root: join(preferences, 'knowledge') })
  const install = (archive: string) => {
    const { directory } = extractKnowledgeZip(archive, join(fixture.temp(), 'unpacked'))
    const { skillId, version, contentFingerprint } = prepareKnowledgeSkillInstall(store, directory).install()
    return { skillId, version, contentFingerprint }
  }
  const foundation = install(foundationZip!)
  const peripheral = install(vcpZip!)
  const part = 'PY32F040R1BT7-E'
  const packageName = 'LQFP64'
  const read = (pin: typeof foundation, request: Record<string, unknown>) => executeBoundKnowledgeQuery({
    store, workspaceRoot,
    binding: {
      format: 'mcu-knowledge-snapshot/0.1', capturedAt: new Date().toISOString(), part, packageName,
      targets: [], skills: [pin],
    },
    pin, allowed: () => true,
    request: { packageId: 'puya.py32f040e', packageVersion: pin.version, device: part, package: packageName, ...request },
  })
  const parameters = { action: 'parameters', instance: 'USART1' }
  expect(await read(foundation, parameters)).toMatchObject({ status: 'not_covered' })
  expect(await read(peripheral, parameters)).toMatchObject({
    status: 'ok', data: { parameters: { BaudRate: { templateInitial: 115200 } } },
  })
  expect(await read(peripheral, { ...parameters, instance: 'USART2' })).toMatchObject({ status: 'not_covered' })
  expect(await read(peripheral, { action: 'coverage' })).toMatchObject({
    status: 'ok', data: { basePackage: { version: foundation.version, contentFingerprint: foundation.contentFingerprint } },
  })
  for (const request of [
    { action: 'info' }, { action: 'pin', pad: 'PA9' },
    { action: 'rcc', instance: 'USART1', includeFrequency: false },
    { action: 'nvic', instance: 'USART1' }, { action: 'dma', instance: 'USART1', direction: 'TX' },
  ]) {
    const original = await read(foundation, request)
    const upgraded = await read(peripheral, request)
    expect(original.status).toBe('ok')
    expect(upgraded.status).toBe('ok')
    expect(upgraded.data).toEqual(original.data)
  }
  writeFileSync(join(workspaceRoot, 'mcustudio.json'), JSON.stringify({
    schemaVersion: 1, hardware: { part, packageName }, knowledgeSkills: [peripheral],
  }))
  const service = await fixture.open(workspaceRoot, [
    { toolCalls: [{ id: 'vcp-body', name: 'read_skill', arguments: { name: peripheral.skillId } }] },
    { toolCalls: [{ id: 'vcp-guide', name: 'read_skill', arguments: {
      name: peripheral.skillId, path: 'references/knowledge/ips/USART/usart1-vcp.md',
    } }] },
    { text: 'done' },
  ], { env: { MCU_PREFERENCE_DIR: preferences } })
  await service.start()
  await service.prompt('读取工程绑定的 USART1 VCP 专项知识')
  const result = (id: string) => {
    const block = service.snapshot().coding?.messages.flatMap(message => message.blocks)
      .find(entry => entry.type === 'tool-call' && entry.toolCallId === id)
    return block?.type === 'tool-call' ? block.result : undefined
  }
  expect(result('vcp-body')).toContain('USART1 VCP')
  expect(result('vcp-guide')).toContain('HAL_UART_Transmit')
}, 120_000)

// Opt in with MCU_KNOWLEDGE_ACCEPTANCE_ZIP=<absolute path>.
const zipPath = process.env.MCU_KNOWLEDGE_ACCEPTANCE_ZIP
const expectedZipSha = '375dcd2a37c208e68c7df5550950c115cd88e399bd55db329d514689aff9d628'
const expectedContentFingerprint = 'sha256:7a1462693bfa64a8180d0f4f455f41ee8e74acc68e277753d5bf9fcd76c95239'

it.skipIf(zipPath === undefined)('reads ADC evidence from the pinned release ZIP', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'knowledge-release-query-'))
  try {
    const library = join(temporary, 'library')
    const extracted = extractKnowledgeZip(zipPath!, join(temporary, 'unpacked'))
    expect(extracted.sha256).toBe(expectedZipSha)
    const store = new KnowledgeSkillStore({ root: library })
    const installed = store.install(extracted.directory)
    expect(installed.contentFingerprint).toBe(expectedContentFingerprint)
    if (installed.querySha256 === undefined) throw new Error('release ZIP has no query.cjs')
    const manifest = store.manifest(installed)
    const pin = {
      skillId: installed.skillId,
      version: installed.version,
      contentFingerprint: installed.contentFingerprint,
    }
    const query = (request: Record<string, unknown> = {}) => executeBoundKnowledgeQuery({
      store,
      workspaceRoot: temporary,
      binding: {
        format: 'mcu-knowledge-snapshot/0.1',
        capturedAt: new Date().toISOString(),
        part: 'PY32F072C1BT7-E',
        packageName: 'LQFP48',
        targets: [{ domain: 'mcu', vendor: 'puya', subject: 'py32f072e' }],
        skills: [pin],
      },
      pin,
      request: {
        packageId: manifest.package_id,
        packageVersion: installed.version,
        device: 'PY32F072C1BT7-E',
        package: 'LQFP48',
        action: 'resolve',
        instance: 'ADC1',
        clock: {
          values: {
            HSI_SRC: 16_000_000,
            SYSCLK_SEL: 'HSISYS',
            AHB_DIV: 'div2',
            APB_DIV: 'div1',
            ADC_DIV: 'div4',
          },
        },
        ...request,
      },
      allowed: () => true,
    })
    const receipt = await query()
    expect(receipt.status).toBe('ok')
    const data = receipt.data as { resources?: { rcc?: { status?: string; data?: { frequencyHz?: number; evidence_refs?: Record<string, unknown> } } } }
    expect(data.resources?.rcc?.status).toBe('ok')
    expect(data.resources?.rcc?.data?.frequencyHz).toBe(2_000_000)
    const evidence = collectKnowledgeEvidence({ data: data.resources?.rcc })
    expect(evidence).toMatchObject({ missing: false })
    expect(evidence.refs).toHaveLength(3)

    const mixed = await query({
      action: 'verify',
      instances: ['USART1'],
      selections: { Mode: 'Asynchronous', DataDirection: 'RX', HardwareFlowControl: 'disable' },
      selectedPins: { RX: { pad: 'PA10', af: 1 } },
      occupiedPins: [],
      clock: {
        values: { HSE_SRC: 40_000_000, SYSCLK_SEL: 'HSE', AHB_DIV: 'div4', APB_DIV: 'div1' },
        measured: { pclkHz: 8_000_000 },
      },
      build: {
        command: 'UV4', exitCode: 0, artifact: 'demo.axf',
        artifactSha256: `sha256:${'a'.repeat(64)}`, sourceManifestSha256: `sha256:${'b'.repeat(64)}`,
      },
    })
    expect(mixed.status).toBe('invalid_value')
    expect((mixed.data as { resources?: { rcc?: { USART1?: { valid?: boolean; frequencyHz?: number } } } }).resources?.rcc?.USART1?.valid).toBe(false)
    expect((mixed.data as { resources?: { rcc?: { USART1?: { frequencyHz?: number } } } }).resources?.rcc?.USART1?.frequencyHz).toBe(8_000_000)

    const usb = await query({
      action: 'rcc',
      instance: 'USB',
      clock: {
        values: { HSI_SRC: 24_000_000, PLL_SRC_SEL: 'HSI', PLL_MUL: 'PLLMUL2' },
        measured: { pclkHz: 8_000_000 },
      },
    })
    expect(usb.status).toBe('ok')
    expect((usb.data as { frequencyHz?: number; sourceConflict?: string }).frequencyHz).toBe(48_000_000)
    expect((usb.data as { sourceConflict?: string }).sourceConflict).toBe('usb-sdk')

    const malformed = await query({
      action: 'rcc',
      instance: 'USART1',
      clock: { values: [], measured: { pclkHz: 8_000_000 } },
    })
    expect(malformed.status).toBe('invalid_input')
    expect((malformed as { field?: string }).field).toBe('clock.values')

    const malformedOuter = await query({ action: 'rcc', instance: 'USART1', clock: [] })
    expect(malformedOuter.status).toBe('invalid_input')
    expect((malformedOuter as { field?: string }).field).toBe('clock')

    const lptim = await query({
      action: 'rcc',
      instance: 'LPTIM1',
      clock: {
        values: {
          HSI_SRC: 24_000_000,
          SYSCLK_SEL: 'HSISYS',
          AHB_DIV: 'div4',
          APB_DIV: 'div1',
          LPTIM_SEL: 'PCLK',
        },
        measured: { pclkHz: 8_000_000 },
      },
    })
    expect(lptim.status).toBe('ok')
    expect((lptim.data as { frequencyHz?: number }).frequencyHz).toBe(8_000_000)
    expect((lptim.data as { frequencyMismatch?: { derivedHz?: number; requestHz?: number } }).frequencyMismatch).toEqual({
      derivedHz: 6_000_000,
      requestHz: 8_000_000,
    })
    const sources = evidence.refs.map(ref => readKnowledgeEvidence({ directory: installed.directory, manifest }, ref))
    expect(sources).toContainEqual(expect.objectContaining({ scope: 'manual', chunkId: 'c750a5b1fedef332', text: expect.stringContaining('RCC_CR.ADC_DIV') }))
    expect(sources).toContainEqual(expect.objectContaining({ scope: 'sdk', lineStart: 1048, text: expect.stringContaining('RCC_APBENR2_ADCEN') }))
  } finally {
    rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
}, 120_000)
