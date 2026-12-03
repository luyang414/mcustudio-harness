import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { detectProjectMcuPart } from '../src/project-mcu.js'

const roots: string[] = []

function temp(): string {
  const root = mkdtempSync(join(tmpdir(), 'mcu-part-'))
  roots.push(root)
  return root
}

function write(root: string, relative: string, text: string): void {
  const path = join(root, ...relative.split('/'))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, text, 'utf8')
}

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('工程 MCU 识别', () => {
  it('自动读取旧配置器文件中的料号，不写入工程描述', () => {
    const root = temp()
    write(root, 'demo.mcustudio', JSON.stringify({ chip: 'PY32F072R1BT7-E' }))
    expect(detectProjectMcuPart(root)).toMatchObject({
      status: 'detected',
      detected: { part: 'PY32F072R1BT7-E', evidence: 'demo.mcustudio' },
    })
    expect(existsSync(join(root, 'mcustudio.json'))).toBe(false)
  })

  it('从 Keil <Device>、IAR .ewp 和 .em_skill.json 识别同一料号', () => {
    const root = temp()
    write(root, 'MDK-ARM/Project.uvprojx', '<Project><Device>PY32F072xB</Device></Project>')
    write(root, 'EWARM/Project.ewp', '<option><name>OGChipSelectEdit</name><state>PY32F072xB</state></option>')
    write(root, '.em_skill.json', JSON.stringify({ skill_profiles: { build: { default: { target_mcu: 'PY32F072xB\tPuya PY32F072xB' } } } }))
    const result = detectProjectMcuPart(root)
    expect(result.status).toBe('detected')
    if (result.status !== 'detected') return
    expect(result.detected.part).toBe('PY32F072xB')
    expect(result.detected.source).toBe('keil-device')
    expect(result.candidates.length).toBe(1)
  })

  it('工程文件互相矛盾时返回冲突，不按优先级猜一个', () => {
    const root = temp()
    write(root, 'MDK-ARM/Project.uvprojx', '<Project><Device>PY32F072xB</Device></Project>')
    write(root, '.em_skill.json', JSON.stringify({ skill_profiles: { build: { default: { target_mcu: 'PY32F003x6' } } } }))
    const result = detectProjectMcuPart(root)
    expect(result.status).toBe('conflict')
    if (result.status !== 'conflict') return
    expect(result.problem).toContain('PY32F072xB')
    expect(result.problem).toContain('PY32F003x6')
    expect(result.candidates.map(candidate => candidate.part).sort()).toEqual(['PY32F003x6', 'PY32F072xB'])
  })

  it('没有可识别构建输入时返回缺失', () => {
    const result = detectProjectMcuPart(temp())
    expect(result.status).toBe('missing')
    if (result.status !== 'missing') return
    expect(result.problem).toContain('未从工程文件识别到完整料号')
  })
})
