import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { collectKnowledgeEvidence } from '@agent-desktop/desktop-protocol'
import { executeBoundKnowledgeQuery } from '../../agent-host/src/knowledge/bound-query.ts'
import { KnowledgeSkillStore } from '../../agent-host/src/knowledge/skill-store.ts'
import { readKnowledgeEvidence } from '../../agent-host/src/knowledge/source-tools.ts'
import { extractKnowledgeZip } from '../src/knowledge-zip.ts'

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
