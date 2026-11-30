import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { KnowledgeSkillEntry } from '@agent-desktop/desktop-host/knowledge'
import { afterEach, describe, expect, it } from 'vitest'
import { buildKnowledgeViewWorkerData, knowledgeViewOptions } from '../src/knowledge-view-worker-input.ts'
import { readProjectClockInputs } from '../src/project-config.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const entry: KnowledgeSkillEntry = {
  skillId: 'kb-mcu-demo-demo',
  version: '0.1.0',
  contentFingerprint: `sha256:${'a'.repeat(64)}`,
  manifestSha256: 'b'.repeat(64),
  treeFingerprint: `sha256-tree:${'c'.repeat(64)}`,
  integrity: 'protected',
  installedAt: '2026-11-29T00:00:00.000Z',
  source: 'test',
  authorization: { documents: true, execute: false },
}

function projectWithClock(clock: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), 'knowledge-worker-input-'))
  roots.push(root)
  writeFileSync(join(root, 'mcustudio.json'), JSON.stringify({
    schemaVersion: 1,
    hardware: { part: 'PY32F072R1BT7-E', packageName: 'LQFP64' },
    clock,
  }))
  return root
}

describe('knowledge view worker input', () => {
  it('carries project clock values from the desktop entry to reader options', () => {
    const clock = {
      format: 'mcu-clock-config/1',
      part: 'PY32F072R1BT7-E',
      packageName: 'LQFP64',
      values: { HSI_SRC: 24_000_000, SYSCLK_SEL: 'HSISYS', AHB_DIV: 'div4', APB_DIV: 'div1' },
    }
    const root = projectWithClock(clock)
    const clockInputs = readProjectClockInputs(root, 'PY32F072R1BT7-E', 'LQFP64')
    const workerData = buildKnowledgeViewWorkerData({
      root: join(root, 'knowledge'), entry, part: 'PY32F072R1BT7-E', packageName: 'LQFP64',
      ...(clockInputs === undefined ? {} : { clockInputs }),
    })

    expect(workerData.clockInputs).toEqual(clock)
    expect(knowledgeViewOptions(workerData)).toEqual({
      part: 'PY32F072R1BT7-E',
      packageName: 'LQFP64',
      instance: 'USART1',
      clockInputs: clock,
    })
  })

  it('carries complete mcu-clock-config values from a matching project target', () => {
    const clock = {
      format: 'mcu-clock-config/1',
      part: 'PY32F072R1BT7-E',
      packageName: 'LQFP64',
      values: { HSI_SRC: 16_000_000, SYSCLK_SEL: 'HSISYS', AHB_DIV: 'div1', APB_DIV: 'div2' },
    }
    const root = projectWithClock(clock)
    const clockInputs = readProjectClockInputs(root, 'PY32F072R1BT7-E', 'LQFP64')
    expect(clockInputs).toEqual(clock)
    expect(knowledgeViewOptions({
      part: 'PY32F072R1BT7-E', packageName: 'LQFP64',
      ...(clockInputs === undefined ? {} : { clockInputs }),
    }).clockInputs).toEqual(clock)
  })

  it('omits clock inputs when the project has no clock evidence', () => {
    const root = projectWithClock({})
    const clockInputs = readProjectClockInputs(root, 'PY32F072R1BT7-E', 'LQFP64')
    const workerData = buildKnowledgeViewWorkerData({
      root: join(root, 'knowledge'), entry, part: 'PY32F072R1BT7-E', packageName: 'LQFP64',
      ...(clockInputs === undefined ? {} : { clockInputs }),
    })

    expect(workerData).not.toHaveProperty('clockInputs')
    expect(knowledgeViewOptions(workerData)).not.toHaveProperty('clockInputs')
  })

  it('does not attach current project clock evidence to an old session target', () => {
    const root = projectWithClock({
      format: 'mcu-clock-config/1',
      part: 'PY32F072R1BT7-E',
      packageName: 'LQFP64',
      values: { HSI_SRC: 8_000_000 },
    })
    expect(readProjectClockInputs(root, 'PY32F072C1BT7-E', 'LQFP48')).toBeUndefined()
  })
})
