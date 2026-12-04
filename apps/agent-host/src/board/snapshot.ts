import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { BOARD_SOURCE_LIMIT } from '@agent-desktop/desktop-protocol'
import { readProjectConfig } from '../knowledge/project-lock.js'
import type { Protel2Netlist } from './altium-protel2.js'
import { inspectProjectBuildTargets, sameBuildTarget, type ProjectBuildTarget } from './build-targets.js'

export const BOARD_SNAPSHOT_FORMAT = 'mcu-board-snapshot/1'
export const BOARD_DIRECTORY = ['.mcustudio', 'boards'] as const
export { BOARD_SOURCE_LIMIT }
export const BOARD_REPORT_LIMIT = 256 * 1024
export const BOARD_FACTS_LIMIT = 64 * 1024 * 1024
const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u
const SHA = /^[a-f0-9]{64}$/u

export interface BoardBinding {
  readonly name: string
  readonly revision: string
  readonly componentRef: string
  readonly part: string
  readonly packageName: string
  readonly target: ProjectBuildTarget
  readonly snapshotId: string
  readonly fingerprint: string
}

export interface BoardSnapshotMetadata {
  readonly format: typeof BOARD_SNAPSHOT_FORMAT
  readonly parserVersion: string
  readonly eda: 'Altium Designer'
  readonly edaVersion: string | null
  readonly exportEntry: string | null
  readonly exportOptions: string | null
  readonly assemblyVariant: string | null
  readonly netlistFormat: 'Protel2'
  readonly exportScope: 'project'
  readonly scopeBasis: 'user-confirmed' | 'project-report'
  readonly source: { readonly fileName: string; readonly sha256: string }
  readonly factsSha256: string
  readonly report?: { readonly fileName: string; readonly sha256: string }
}

export interface BoardSnapshot {
  readonly binding: BoardBinding
  readonly metadata: BoardSnapshotMetadata
  readonly netlist: Protel2Netlist
}

type StoredBoard =
  | { readonly status: 'unbound' }
  | { readonly status: 'unavailable'; readonly reason: string; readonly binding?: BoardBinding }
  | ({ readonly status: 'ready' } & BoardSnapshot)

export type ProjectBoard = StoredBoard | {
  readonly status: 'inapplicable'
  readonly binding: BoardBinding
  readonly reason: 'hardware-changed' | 'target-changed'
}

export const boardDigest = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex')

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown, limit = 256): value is string {
  // oxlint-disable-next-line no-control-regex -- persisted identifiers must fit on one line.
  return typeof value === 'string' && value.trim() !== '' && value.length <= limit && !/[\u0000-\u001f\u007f]/u.test(value)
}

export function readBoardBuildTarget(value: unknown): ProjectBuildTarget | undefined {
  if (!record(value) || !text(value.path, 1024) || !text(value.toolchain)
    || value.path.includes('\\') || value.path.includes(':')
    || value.path.split('/').some(segment => segment === '' || segment === '.' || segment === '..')
    || value.selector !== null && !text(value.selector)
    || value.part !== undefined && !text(value.part)) return undefined
  const { path, toolchain, selector, part } = value
  return { path, toolchain, selector, ...(part === undefined ? {} : { part }) }
}

export function readBoardBinding(value: unknown): BoardBinding | undefined {
  if (!record(value) || !text(value.name) || !text(value.revision) || !text(value.componentRef)
    || !text(value.part) || !text(value.packageName) || typeof value.snapshotId !== 'string' || !ID.test(value.snapshotId)
    || typeof value.fingerprint !== 'string' || !SHA.test(value.fingerprint)) return undefined
  const target = readBoardBuildTarget(value.target)
  if (target === undefined) return undefined
  const { name, revision, componentRef, part, packageName, snapshotId, fingerprint } = value
  return { name, revision, componentRef, part, packageName, target, snapshotId, fingerprint }
}

export function boardSnapshotDirectory(root: string, snapshotId: string): string {
  if (!ID.test(snapshotId)) throw new Error('Invalid board snapshot ID')
  return join(root, ...BOARD_DIRECTORY, snapshotId)
}

function readFile(path: string, limit: number): Buffer {
  const info = lstatSync(path, { bigint: true })
  if (!info.isFile() || info.nlink !== 1n || info.size === 0n || info.size > BigInt(limit)) throw new Error('Invalid board snapshot file')
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const unchanged = () => {
      const current = fstatSync(fd, { bigint: true })
      return current.isFile() && current.nlink === 1n && info.dev === current.dev && info.ino === current.ino
        && info.size === current.size && info.mtimeNs === current.mtimeNs && info.ctimeNs === current.ctimeNs
    }
    if (!unchanged()) throw new Error('Board snapshot file changed')
    const bytes = Buffer.alloc(Number(info.size))
    let offset = 0
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset)
      if (count === 0) throw new Error('Board snapshot file was truncated')
      offset += count
    }
    if (!unchanged()) throw new Error('Board snapshot file changed')
    return bytes
  } finally {
    closeSync(fd)
  }
}

function source(value: unknown): boolean {
  return record(value) && text(value.fileName) && typeof value.sha256 === 'string' && SHA.test(value.sha256)
}

function metadataValid(value: unknown): value is BoardSnapshotMetadata {
  return record(value) && value.format === BOARD_SNAPSHOT_FORMAT && text(value.parserVersion)
    && value.eda === 'Altium Designer' && (value.edaVersion === null || text(value.edaVersion))
    && value.netlistFormat === 'Protel2' && value.exportScope === 'project'
    && (value.exportEntry === null || text(value.exportEntry))
    && (value.exportOptions === null || text(value.exportOptions))
    && (value.assemblyVariant === null || text(value.assemblyVariant))
    && (value.scopeBasis === 'project-report' ? source(value.report) : value.scopeBasis === 'user-confirmed' && value.report === undefined)
    && source(value.source) && typeof value.factsSha256 === 'string' && SHA.test(value.factsSha256)
}

const line = (value: unknown): boolean => typeof value === 'number' && Number.isSafeInteger(value) && value > 0

function netlistValid(value: unknown): value is Protel2Netlist {
  if (!record(value) || value.format !== 'protel2' || (value.encoding !== 'utf-8' && value.encoding !== 'gb18030')
    || !Array.isArray(value.components) || !Array.isArray(value.nets)) return false
  return value.components.every(row => record(row) && text(row.ref) && line(row.line)
    && typeof row.footprint === 'string' && typeof row.partType === 'string' && typeof row.description === 'string')
    && value.nets.every(net => record(net) && typeof net.name === 'string' && line(net.line) && Array.isArray(net.endpoints)
      && net.endpoints.every(pin => record(pin) && text(pin.ref) && text(pin.pin) && typeof pin.details === 'string' && line(pin.line)))
}

function loadSnapshot(root: string, binding: BoardBinding): BoardSnapshot {
  const canonical = realpathSync.native(root)
  let directory = canonical
  for (const segment of [...BOARD_DIRECTORY, binding.snapshotId]) {
    directory = join(directory, segment)
    if (!lstatSync(directory).isDirectory() || realpathSync.native(directory) !== directory) {
      throw new Error('Invalid board snapshot directory')
    }
  }
  const metadataBytes = readFile(join(directory, 'metadata.json'), 16 * 1024)
  if (boardDigest(metadataBytes) !== binding.fingerprint) throw new Error('Board snapshot fingerprint mismatch')
  const metadata: unknown = JSON.parse(metadataBytes.toString('utf8'))
  if (!metadataValid(metadata)) throw new Error('Invalid board snapshot metadata')
  const facts = readFile(join(directory, 'netlist.json'), BOARD_FACTS_LIMIT)
  if (boardDigest(facts) !== metadata.factsSha256
    || boardDigest(readFile(join(directory, 'source.net'), BOARD_SOURCE_LIMIT)) !== metadata.source.sha256
    || metadata.report !== undefined && boardDigest(readFile(join(directory, 'status-report.txt'), BOARD_REPORT_LIMIT)) !== metadata.report.sha256) {
    throw new Error('Board snapshot content mismatch')
  }
  const netlist: unknown = JSON.parse(facts.toString('utf8'))
  if (!netlistValid(netlist) || !netlist.components.some(row => row.ref === binding.componentRef)) throw new Error('Invalid board netlist facts')
  return { binding, metadata, netlist }
}

/** Reimport can compare the previous record even when the build target has since changed. */
export function readStoredBoard(root: string, value: unknown): StoredBoard {
  if (value === undefined) return { status: 'unbound' }
  const binding = readBoardBinding(value)
  if (binding === undefined) return { status: 'unavailable', reason: 'invalid-binding' }
  try {
    return { status: 'ready', ...loadSnapshot(root, binding) }
  } catch {
    return { status: 'unavailable', reason: 'snapshot-missing-or-invalid', binding }
  }
}

export function readProjectBoard(root: string): ProjectBoard {
  const config = readProjectConfig(root)
  if (config.problem !== undefined) return { status: 'unavailable', reason: 'invalid-project-config' }
  const board = readStoredBoard(root, config.value?.boardBinding)
  if (board.status !== 'ready') return board
  const { binding } = board
  const hardware = config.value?.hardware
  if (!record(hardware) || typeof hardware.part !== 'string' || hardware.part.trim() !== binding.part
    || typeof hardware.packageName !== 'string' || hardware.packageName.trim() !== binding.packageName) {
    return { status: 'inapplicable', binding, reason: 'hardware-changed' }
  }
  const targets = inspectProjectBuildTargets(root).filter(row => sameBuildTarget(row, binding.target))
  if (targets.length !== 1 || targets[0]?.part !== binding.target.part) {
    return { status: 'inapplicable', binding, reason: 'target-changed' }
  }
  return board
}
