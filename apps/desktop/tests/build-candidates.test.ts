import { describe, expect, it } from 'vitest'
import { BuildCandidates, buildPreparation, filterBuildEntries } from '../src/build-candidates.js'
import type { ProjectBuildConfig } from '../src/project-config.js'

const facts = { configId: 'make', fingerprint: 'configuration-and-tools' }
const view = { entryPath: 'Makefile', target: 'all', toolchain: 'gcc' as const,
  displayName: 'Make', toolPath: 'D:/tools/make.exe', toolVersion: 'GNU Make 4' }

describe('session build candidates', () => {
  it('prepares a single candidate and consumes it at most once', () => {
    const candidates = new BuildCandidates()
    candidates.useContext('host-a:project-a:session-a')
    const candidate = candidates.issue(facts, view)
    expect(candidate.id).not.toBe(facts.configId)
    expect(buildPreparation([candidate])).toEqual({ status: 'ready', candidate })
    expect(candidates.take('wrong')).toBeUndefined()
    expect(candidates.take(candidate.id)).toMatchObject(facts)
    expect(candidates.take(candidate.id)).toBeUndefined()
  })

  it('expires candidates and invalidates them even when returning to the original session', () => {
    let now = 0
    const candidates = new BuildCandidates(() => now)
    candidates.useContext('host-a:project-a:session-a')
    const expired = candidates.issue(facts, view)
    now += 5 * 60_000
    expect(candidates.take(expired.id)).toBeUndefined()
    const unsubmitted = candidates.issue(facts, view)
    const submitting = candidates.take(candidates.issue(facts, view).id)!
    expect(candidates.isCurrent(submitting.generation)).toBe(true)
    candidates.useContext('host-a:project-a:session-b')
    candidates.useContext('host-a:project-a:session-a')
    expect(candidates.take(unsubmitted.id)).toBeUndefined()
    expect(candidates.isCurrent(submitting.generation)).toBe(false)
  })

  it('only returns entries matching the requested backend', () => {
    const common = { revision: 1, workdir: '.', target: 'all' }
    const make: ProjectBuildConfig = { ...common, id: 'make', displayName: 'Make',
      entryType: 'makefile', entryPath: 'Makefile', toolchain: 'gcc' }
    const keil: ProjectBuildConfig = { ...common, id: 'keil', displayName: 'Keil',
      entryType: 'keil-project', entryPath: 'Blink.uvprojx', toolchain: 'keil-mdk' }
    const cmake: ProjectBuildConfig = { ...common, id: 'cmake', displayName: 'CMake',
      entryType: 'cmake-project', entryPath: 'CMakeLists.txt', toolchain: 'cmake-gcc' }
    const iar: ProjectBuildConfig = { ...common, id: 'iar', displayName: 'IAR',
      entryType: 'iar-project', entryPath: 'Blink.ewp', toolchain: 'iar-ewarm' }
    const entries = [make, keil, cmake, iar]
    expect(filterBuildEntries(entries, 'keil')).toEqual([keil])
    expect(filterBuildEntries(entries, 'makefile')).toEqual([make])
    expect(filterBuildEntries(entries, 'cmake')).toEqual([cmake])
    expect(filterBuildEntries(entries, 'iar')).toEqual([iar])
    expect(filterBuildEntries([make], 'keil')).toEqual([])
    expect(filterBuildEntries([make, keil], 'cmake')).toEqual([])
    expect(filterBuildEntries([make, keil], 'iar')).toEqual([])
  })

  it('keeps the selected IarBuild installation with the candidate', () => {
    const candidates = new BuildCandidates()
    candidates.useContext('host-a:project-a:session-a')
    const selectedExecutable = 'D:/tools/EWARM-9/common/bin/IarBuild.exe'
    const candidate = candidates.issue({ ...facts, selectedExecutable }, {
      ...view, toolchain: 'iar-ewarm', toolPath: selectedExecutable,
    })
    expect(candidates.take(candidate.id)).toMatchObject({ ...facts, selectedExecutable })
  })
})
