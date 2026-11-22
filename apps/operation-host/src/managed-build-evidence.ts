import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { ArchivedArtifact, BuildArchive } from './build-archive.js'
import { verifyManagedPath, type BuildConfigSnapshot } from './config-snapshot.js'
import { validateIntelHex } from './hex.js'

const MAX_MANIFEST_BYTES = 16 * 1024 * 1024
const MAX_HEX_BYTES = 16 * 1024 * 1024

export function verifyManagedBuildInputs(snapshot: BuildConfigSnapshot): void {
  const { projectRoot, outputDirectory, inputFiles } = snapshot
  if (outputDirectory === undefined || inputFiles === undefined) return
  verifyManagedPath(projectRoot, snapshot.cwd, 'directory')
  verifyManagedPath(projectRoot, outputDirectory, 'output')
  if (snapshot.toolchain === 'cmake-gcc') {
    for (const name of ['CMakePresets.json', 'CMakeUserPresets.json']) {
      const path = join(snapshot.cwd, name)
      if (lstatSync(path, { throwIfNoEntry: false }) !== undefined && !inputFiles.some(input => input.path === path)) {
        throw new Error(`unregistered preset manifest: ${name}`)
      }
    }
  }
  for (const input of inputFiles) {
    verifyManagedPath(projectRoot, input.path, 'file')
    const before = lstatSync(input.path, { bigint: true })
    if (before.size > BigInt(MAX_MANIFEST_BYTES)) throw new Error('registered build input is oversized')
    const bytes = readFileSync(input.path)
    const after = lstatSync(input.path, { bigint: true })
    if (!after.isFile() || after.nlink !== 1n || after.dev !== before.dev || after.ino !== before.ino
      || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs
      || BigInt(bytes.length) !== before.size || sha256(bytes) !== input.sha256) {
      throw new Error(`build input changed: ${relative(projectRoot, input.path)}`)
    }
  }
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

interface NativeHex {
  path: string
  sha256: string
  mtimeMs: number
}

/** Enumerate project output without following reparse points or accepting partial evidence. */
function walkManagedOutput(projectRoot: string, outputDirectory: string, onFile: (path: string) => void): void {
  verifyManagedPath(projectRoot, outputDirectory, 'output')
  if (lstatSync(outputDirectory, { throwIfNoEntry: false }) === undefined) return
  const pending = [outputDirectory]
  let entries = 0
  while (pending.length > 0) {
    const directory = pending.pop()!
    verifyManagedPath(projectRoot, directory, 'directory')
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (++entries > 25_000) throw new Error('managed output enumeration limit exceeded')
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) throw new Error('managed output contains a linked path')
      if (entry.isDirectory()) pending.push(path)
      else if (entry.isFile()) onFile(path)
    }
  }
}

export function readNativeHex(projectRoot: string, outputDirectory: string): NativeHex[] {
  const result: NativeHex[] = []
  walkManagedOutput(projectRoot, outputDirectory, path => {
    if (!/\.hex$/iu.test(path)) return
    verifyManagedPath(projectRoot, path, 'file')
    const before = lstatSync(path)
    if (before.size > MAX_HEX_BYTES || result.length >= 32) throw new Error('managed HEX enumeration limit exceeded')
    const bytes = readFileSync(path)
    const after = lstatSync(path)
    if (before.ino !== after.ino || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
      || before.size !== bytes.length || after.size !== bytes.length) throw new Error('managed HEX changed while reading')
    result.push({ path, sha256: sha256(bytes), mtimeMs: after.mtimeMs })
  })
  return result
}

export function readManagedDepfiles(projectRoot: string, outputDirectory: string): string[] {
  const files: string[] = []
  walkManagedOutput(projectRoot, outputDirectory, path => {
    if (!/\.d$/iu.test(path)) return
    verifyManagedPath(projectRoot, path, 'file')
    if (lstatSync(path).size > MAX_MANIFEST_BYTES) throw new Error('oversized dependency file')
    files.push(path)
  })
  return files
}

export function archiveFreshHex(
  archive: BuildArchive,
  outputDirectory: string,
  previous: readonly NativeHex[],
  buildStartedAt: string,
): ArchivedArtifact[] {
  const oldDigests = new Set(previous.map(candidate => candidate.sha256))
  const current = readNativeHex(archive.projectRoot, outputDirectory)
  const fresh = current.filter(candidate =>
    // Windows wall-clock and filesystem timestamps have different precision. The pre-build
    // content baseline is mandatory even when a file's timestamp falls inside this window.
    !oldDigests.has(candidate.sha256) && candidate.mtimeMs >= Date.parse(buildStartedAt) - 2_000)
  // With only a directory declaration, more than one fresh HEX is ambiguous.
  const candidate = fresh[0]
  if (fresh.length !== 1 || candidate === undefined) return []
  verifyManagedPath(archive.projectRoot, candidate.path, 'file')
  const bytes = readFileSync(candidate.path)
  if (sha256(bytes) !== candidate.sha256 || !validateIntelHex(bytes.toString('utf8')).valid) return []
  verifyManagedPath(archive.projectRoot, archive.outputDir, 'directory')
  const path = join(archive.outputDir, 'firmware.hex')
  writeFileSync(path, bytes, { flag: 'wx' })
  return [{
    artifactId: `hex-${candidate.sha256.slice(0, 16)}`,
    role: 'hex',
    relativePath: 'output/firmware.hex',
    size: bytes.length,
    sha256: candidate.sha256,
    mtimeMs: candidate.mtimeMs,
  }]
}
