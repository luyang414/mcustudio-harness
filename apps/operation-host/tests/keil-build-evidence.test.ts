import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { takeInputSnapshot } from '../src/input-snapshot.js'
import { readKeilOutputBaseline, verifyKeilBuildEvidence } from '../src/keil-build-evidence.js'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('Keil AC5 build evidence', () => {
  function fixture(mode?: string) {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'keil-proof-')))
    roots.push(root)
    const projectRoot = join(root, 'project')
    const outputDirectory = join(projectRoot, 'Output')
    const toolRoot = join(root, 'Keil')
    const compiler = join(toolRoot, 'ARM', 'ARMCC', 'Bin')
    const runtime = join(toolRoot, 'ARM', 'ARMCC', 'lib', 'armlib')
    mkdirSync(runtime, { recursive: true })
    mkdirSync(compiler, { recursive: true })
    mkdirSync(outputDirectory, { recursive: true })
    writeFileSync(join(runtime, 'mc_p.l'), 'runtime')
    writeFileSync(join(projectRoot, 'main.c'), 'int main(void) { return 0; }')
    if (mode === 'stale-deps') writeFileSync(join(outputDirectory, 'main.d'), '.\\output\\main.o: main.c\n')
    if (mode === 'external-scatter') writeFileSync(join(root, 'outside.sct'), 'LR 0x08000000 { ER 0x08000000 { .ANY (+RO) } }\n')
    const snapshot = takeInputSnapshot(mode === 'uncovered-runtime' ? [projectRoot] : [projectRoot, runtime],
      new Date().toISOString(), { excludedPrefixes: [outputDirectory] })
    const previous = readKeilOutputBaseline(projectRoot, outputDirectory)
    const buildStartedAt = new Date().toISOString()
    const axf = Buffer.alloc(85)
    Buffer.from([127, 69, 76, 70, 1, 1, 1]).copy(axf)
    axf.writeUInt16LE(2, 16)
    axf.writeUInt16LE(40, 18)
    axf.writeUInt32LE(1, 20)
    axf.writeUInt32LE(0x08000001, 24)
    axf.writeUInt32LE(52, 28)
    axf.writeUInt16LE(52, 40)
    axf.writeUInt16LE(32, 42)
    axf.writeUInt16LE(1, 44)
    axf.writeUInt32LE(1, 52)
    axf.writeUInt32LE(84, 56)
    axf.writeUInt32LE(0x08000000, 64)
    axf.writeUInt32LE(1, 68)
    axf.writeUInt32LE(1, 72)
    axf[84] = 0x42
    writeFileSync(join(outputDirectory, 'Project.axf'), axf)
    writeFileSync(join(outputDirectory, 'Project.hex'), ':020000040800F2\n'
      + (mode === 'different-hex' ? ':0100000043BC\n' : ':0100000042BD\n') + ':00000001FF\n')
    writeFileSync(join(outputDirectory, 'Project.map'), [
      'Component: ARM Compiler 5.06 update 7 (build 960) Tool: armlink [4d3601]',
      'Image component sizes', '      Code (inc. data)   RO Data    RW Data    ZI Data      Debug   Library Name',
      '', '       170         16          0          0          0        240   mc_p.l', '',
      '    ----------------------------------------------------------------------',
    ].join('\n'))
    writeFileSync(join(outputDirectory, 'Project.lnp'), [
      '--cpu Cortex-M0+', '".\\output\\main.o"',
      '--library_type=microlib --strict --scatter ' + (mode === 'external-scatter' ? '"..\\outside.sct"' : '".\\Output\\Project.sct"'),
      '--summary_stderr --info summarysizes --map --load_addr_map_info --xref --callgraph --symbols',
      '--info sizes --info totals --info unused --info veneers',
      '--list ".\\Output\\Project.map" -o .\\Output\\Project.axf',
    ].join('\n'))
    writeFileSync(join(outputDirectory, 'Project.sct'), 'LR 0x08000000 { ER 0x08000000 { .ANY (+RO) } }\n')
    writeFileSync(join(outputDirectory, 'main.o'), 'object')
    if (mode !== 'stale-deps' && mode !== 'missing-deps') {
      writeFileSync(join(outputDirectory, 'main.d'), '.\\output\\main.o: '
        + (mode === 'uncovered-dep' ? 'C:\\outside\\main.c' : 'main.c') + '\n')
    }
    const log = [
      "*** Using Compiler 'V5.06 update 7 (build 960)', folder: '" + compiler + "'",
      "Build target '" + (mode === 'different-target' ? 'Other' : 'Project') + "'",
      'compiling main.c...', 'linking...', 'Program Size: Code=1 RO-data=0 RW-data=0 ZI-data=0',
      ...(mode === 'missing-converter' ? [] : ['FromELF: creating hex file...']),
      '".\\Output\\Project.axf" - 0 Error(s), 0 Warning(s).', 'Build Time Elapsed:  00:00:01',
    ].join('\n')
    return { projectRoot, outputDirectory, outputName: 'Project', cwd: projectRoot, target: 'Project',
      executable: join(toolRoot, 'UV4', 'UV4.exe'), snapshot, previous, buildStartedAt, log }
  }

  it('matches a clean rebuild to the selected target and attributable HEX bytes', () => {
    const input = fixture()
    expect(verifyKeilBuildEvidence(input)).toMatchObject({
      coverage: { files: 1, gap: null }, hexPath: join(input.outputDirectory, 'Project.hex'),
    })
  })

  it.each(['stale-deps', 'missing-deps', 'external-scatter', 'uncovered-runtime', 'uncovered-dep',
    'different-hex', 'different-target', 'missing-converter'])('fails closed with %s', mode => {
    expect(() => verifyKeilBuildEvidence(fixture(mode))).toThrow()
  })
})
