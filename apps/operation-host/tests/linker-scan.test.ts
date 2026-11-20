import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findLinkerScriptInLog, scanLinkerIncludes } from '../src/linker-scan.ts'

const roots: string[] = []

function scratch(): { root: string; outside: string } {
  const root = mkdtempSync(join(tmpdir(), 'mcu-linker-scan-'))
  roots.push(root)
  const outside = join(root, 'outside')
  mkdirSync(outside)
  return { root, outside }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

describe('linker script scan', () => {
  it('accepts an include chain that stays inside the monitored root', () => {
    const { root } = scratch()
    writeFileSync(join(root, 'inner.ld'), 'PROBE = 1;\n')
    writeFileSync(join(root, 'main.ld'), 'INCLUDE "inner.ld"\n')
    expect(scanLinkerIncludes(join(root, 'main.ld'), [root])).toEqual({ gaps: [] })
  })

  it('reports an include that resolves outside the monitored roots', () => {
    const { root, outside } = scratch()
    mkdirSync(join(root, 'project'))
    writeFileSync(join(outside, 'outside.ld'), 'PROBE = 1;\n')
    writeFileSync(join(root, 'project', 'main.ld'), `INCLUDE "${join(outside, 'outside.ld')}"\n`)
    expect(scanLinkerIncludes(join(root, 'project', 'main.ld'), [join(root, 'project')]).gaps)
      .toEqual([expect.stringContaining('linker-input-outside-monitoring')])
  })

  it('reports the depth limit instead of claiming full coverage', () => {
    const { root, outside } = scratch()
    mkdirSync(join(root, 'chain'))
    writeFileSync(join(outside, 'outside.ld'), 'PROBE = 1;\n')
    writeFileSync(join(root, 'chain', 'c7.ld'), `INCLUDE "${join(outside, 'outside.ld')}"\n`)
    for (let index = 6; index >= 1; index -= 1) {
      writeFileSync(join(root, 'chain', `c${index}.ld`), `INCLUDE "c${index + 1}.ld"\n`)
    }
    writeFileSync(join(root, 'main.ld'), 'INCLUDE "chain/c1.ld"\n')
    expect(scanLinkerIncludes(join(root, 'main.ld'), [root]).gaps).toContain('linker-script-depth-exceeded')
  })

  it('takes the linker script from the actual link command, not the snapshot candidate', () => {
    const log = [
      'arm-none-eabi-gcc -c -T ignored.c -o main.o main.c',
      'arm-none-eabi-gcc main.o -mcpu=cortex-m0plus -T../outside.ld -o build/Project.elf',
    ].join('\r\n')
    expect(findLinkerScriptInLog(log, 'C:/project/EIDE')).toBe(resolve('C:/project/EIDE', '../outside.ld'))
    expect(findLinkerScriptInLog('arm-none-eabi-gcc -c main.c -o main.o', 'C:/project/EIDE')).toBeUndefined()
  })
})
