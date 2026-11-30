import { renderToStaticMarkup } from 'react-dom/server'
import type { CodingChangesView, CodingView } from '@agent-desktop/desktop-protocol'
import { describe, expect, it } from 'vitest'
import type { HardwarePin, HardwareViews } from '../../src/hardware-views-contract.js'
import { UsartEvidencePanel, buildState, chipSupportState, proposalFromCoding, proposalState, sourceState, writtenState } from '../src/mcu/UsartEvidencePanel'

const pa9: HardwarePin = {
  number: 42, pad: 'PA9', port: 'GPIOA', kind: 'gpio', side: 'left',
  functions: [{ signal: 'USART1_TX', value: 'GPIO_AF1_USART1', af: 1 }],
}
const pa10: HardwarePin = {
  number: 43, pad: 'PA10', port: 'GPIOA', kind: 'gpio', side: 'left',
  functions: [{ signal: 'USART1_RX', value: 'GPIO_AF1_USART1', af: 1 }],
}

function views(overrides: Partial<HardwareViews> = {}): HardwareViews {
  return {
    pack: { skillId: 'kb-mcu-test', version: '0.1.0', fingerprint: 'sha256:test', distribution: 'local_only' },
    device: { part: 'PY32F072R1BT7-E', package: 'LQFP64' },
    pins: [pa9, pa10],
    peripheral: {
      pack: { skillId: 'kb-mcu-test', version: '0.1.0', fingerprint: 'sha256:test' },
      instances: [{ name: 'USART1', ipType: 'USART', profile: '1.0', rccSource: 'PCLK', modules: [] }],
    },
    clock: {
      pack: { skillId: 'kb-mcu-test', version: '0.1.0', fingerprint: 'sha256:test' },
      nodes: [], formulas: {}, values: {},
      selected: { instance: 'USART1', consumerPath: [], activePath: null, values: {} }, paths: [],
    },
    health: { status: 'ok', checks: [], counts: { pins: 2, gpioPins: 2, instances: 1, clockConsumers: 0 }, gaps: [] },
    source: 'session', sessionId: 'workspace:session', projectRoot: 'D:\\project',
    sourceEvidence: {
      status: 'detected', instance: 'USART1', files: ['Src/main.c'], baudRate: 9600, buildTarget: 'Project',
      matches: [{ path: 'Src/main.c', line: 42, text: 'huart1.Init.BaudRate = 9600;' }],
    },
    ...overrides,
  }
}

function changes(diff = '- BaudRate = 115200;\n+ BaudRate = 9600;'): CodingChangesView {
  return {
    git: { state: 'available', status: 'M Src/main.c', diff, stagedDiff: '', untracked: [], truncated: false },
    revert: { revision: 'r1', allowed: true, files: [{ path: 'Src/main.c', revertible: true, origin: 'file-tool' }] },
  }
}

function codingWithDiff(path: string, oldText: string, newText: string): Pick<CodingView, 'messages'> {
  return {
    messages: [
      { role: 'user', turnId: 'turn-1', timestamp: 1, blocks: [] },
      { role: 'assistant', turnId: 'turn-1', timestamp: 2, blocks: [{
        type: 'tool-call', id: 'write-1', toolCallId: 'write-1', name: 'edit_file', status: 'completed', args: '',
        fileDiffs: [{ path, oldText, newText }],
      }] },
    ],
  } as never
}

function codingWithWrite(path = 'Src/main.c', before = 115200, after = 9600, includeUsart = true): Pick<CodingView, 'messages'> {
  const instance = includeUsart ? 'huart1.Instance = USART1;\n' : ''
  return codingWithDiff(path, `${instance}huart1.Init.BaudRate = ${before};`, `${instance}huart1.Init.BaudRate = ${after};`)
}

describe('UsartEvidencePanel', () => {
  it('marks chip support only when the pack has USART1 and PA9/PA10 AF1 routes', () => {
    expect(chipSupportState(views()).state).toBe('ok')
    expect(chipSupportState(views({ pins: [pa9] })).state).toBe('missing')
    expect(chipSupportState(views({ peripheral: { ...views().peripheral, instances: [] } })).state).toBe('missing')
  })

  it('reports detected source with path and line, and keeps not-detected explicit', () => {
    expect(sourceState(views())).toMatchObject({ state: 'ok', result: '已识别', detail: 'Src/main.c:42 · 9600 bps' })
    expect(sourceState(views({ sourceEvidence: { status: 'not-detected', instance: 'USART1', files: [], matches: [] } })))
      .toMatchObject({ state: 'missing', result: '尚未识别占用' })
  })

  it('shows written only for the current turn USART1 file diff and keeps build failure separate', () => {
    expect(writtenState(undefined, undefined).result).toBe('尚未写入')
    expect(writtenState(changes(), undefined).result).toBe('尚未写入')
    expect(writtenState(undefined, codingWithWrite()).result).toBe('已写入')
    expect(writtenState(undefined, codingWithWrite('other.c', 115200, 9600)).result).toBe('已写入')
    expect(writtenState(undefined, codingWithWrite('Src/other.c', 57600, 9600, false)).result).toBe('尚未写入')
    const usart2Only = codingWithDiff('Src/main.c',
      'huart2.Instance = USART2;\nhuart2.Init.BaudRate = 57600;\nhuart1.Instance = USART1;\nhuart1.Init.BaudRate = 115200;',
      'huart2.Instance = USART2;\nhuart2.Init.BaudRate = 9600;\nhuart1.Instance = USART1;\nhuart1.Init.BaudRate = 115200;')
    expect(writtenState(undefined, usart2Only).result).toBe('尚未写入')
    expect(buildState({ messages: [{ role: 'user', turnId: 'turn-1', observations: [{ stage: 'build', status: 'failed' }] }] } as never))
      .toMatchObject({ state: 'error', result: '失败' })
  })

  it('rejects a build observation from another project/target or without ownership metadata', () => {
    const message = (project: string | undefined, target = 'Project') => ({
      messages: [{ role: 'user', turnId: 'turn-1', observations: [{ stage: 'build', status: 'passed', project, target,
        sourceManifestSha256: `sha256:${'a'.repeat(64)}`, artifactSha256: `sha256:${'b'.repeat(64)}` }] }],
    } as never)
    expect(buildState(message('D:\\other'), views())).toMatchObject({ state: 'error', result: '归属不符' })
    expect(buildState(message(undefined), views())).toMatchObject({ state: 'warning', result: '归属不明' })
    expect(buildState(message('D:\\project', 'Other'), views())).toMatchObject({ state: 'error', result: '归属不符' })
    expect(buildState(message('D:\\project'), views())).toMatchObject({ state: 'ok', result: '通过' })
  })

  it('reads the latest completed Host-validated proposal and ignores failed calls', () => {
    const proposal = {
      instance: 'USART1', pins: { before: ['PA9', 'PA10'], after: ['PA9', 'PA10'] },
      clock: { before: 'PCLK', after: 'PCLK' }, baud: { before: 115200, after: 9600 }, reason: '115200 → 9600',
    }
    const coding = {
      messages: [{
        role: 'user', turnId: 'turn-1', timestamp: 1, blocks: [],
      }, {
        turnId: 'turn-1', timestamp: 2, blocks: [{
          type: 'tool-call', id: 'call-1', toolCallId: 'call-1', name: 'mcu_usart_proposal', status: 'completed', args: '',
          usartProposal: proposal,
        }],
      }],
    } as never
    expect(proposalFromCoding(coding)).toMatchObject({
      pins: { before: ['PA9', 'PA10'], after: ['PA9', 'PA10'] }, baud: { before: 115200, after: 9600 }, turnId: 'turn-1',
    })
    expect(proposalState(proposalFromCoding(coding))).toMatchObject({ detail: expect.stringContaining('115200 → 9600 bps') })
    const failed = {
      messages: [{ role: 'user', turnId: 'turn-2', timestamp: 3, blocks: [] }, {
        turnId: 'turn-2', timestamp: 4, blocks: [{ type: 'tool-call', id: 'call-2', toolCallId: 'call-2', name: 'mcu_usart_proposal', status: 'failed', args: '', usartProposal: proposal }],
      }],
    } as never
    expect(proposalFromCoding(failed)).toBeUndefined()
  })

  it('renders all five evidence stages', () => {
    const html = renderToStaticMarkup(<UsartEvidencePanel view={views()} changes={changes()} coding={codingWithWrite()} />)
    expect(html).toContain('USART1 证据链')
    expect(html).toContain('芯片支持')
    expect(html).toContain('源码识别')
    expect(html).toContain('本轮建议')
    expect(html).toContain('已写入')
    expect(html).toContain('构建')
    expect(html).toContain('已写入')
    expect(html).toContain('本轮无建议')
  })
})
