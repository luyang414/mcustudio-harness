import {
  closeSync, constants, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdtempSync, openSync, readSync, realpathSync,
  renameSync, rmdirSync, unlinkSync, writeFileSync, type BigIntStats,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { workspacePath } from '@agent-desktop/workspace-fs'

const MAX_PREVIEW_LENGTH = 8192
const MAX_FILE_BYTES = 1024 * 1024
const STAGING_PREFIX = '.mcu-peripheral-'
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
// Firmware text may contain tabs and either newline character.
const NON_TEXT = /[^\P{Cc}\t\r\n]|\p{Cs}/u

interface FileDiff {
  path: string
  oldText: string | null
  newText: string
}

interface Snapshot {
  stat: BigIntStats
  bytes: Buffer
}

interface Directory {
  path: string
  stat: BigIntStats
}

interface Workspace {
  requested: string
  root: Directory
}

interface PlannedFile {
  diff: FileDiff
  absolute: string
  parents: Directory[]
  before: Snapshot | null
  after: Buffer
}

interface StagedFile {
  plan: PlannedFile
  directory: Directory
  output: string
  backup: string
  displaced: string
  outputStat?: BigIntStats
  pendingProbe?: string
  captured: boolean
  published: boolean
}

/** A recovery error distinguishes a partial rollback from a committed edit with staging left on disk. */
export class PeripheralEditRecoveryError extends AggregateError {
  constructor(
    readonly status: 'rollback-incomplete' | 'applied-cleanup-incomplete',
    errors: readonly Error[],
    readonly fileDiffs?: readonly FileDiff[],
    cause?: unknown,
  ) {
    const summary = status === 'rollback-incomplete' ? 'Peripheral edit rollback incomplete' : 'Peripheral edits applied, staging cleanup incomplete'
    const original = cause instanceof Error ? ` (${cause.message})` : ''
    super(errors, `${summary}${original}: ${errors.map(error => error.message).join(' | ')}`, { cause })
    this.name = 'PeripheralEditRecoveryError'
  }
}

function sameIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.birthtimeNs === right.birthtimeNs
}

function sameVersion(left: BigIntStats, right: BigIntStats): boolean {
  return sameIdentity(left, right) && left.size === right.size && left.nlink === right.nlink
    && left.mode === right.mode && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs
}

function directoryAt(path: string): Directory {
  const stat = lstatSync(path, { bigint: true })
  if (!stat.isDirectory() || realpathSync.native(path) !== path) throw new Error(`Expected a canonical workspace directory: ${path}`)
  return { path, stat }
}

function checkDirectory(directory: Directory): void {
  if (!sameIdentity(directory.stat, directoryAt(directory.path).stat)) throw new Error(`Directory identity changed: ${directory.path}`)
}

function checkLocation(workspace: Workspace, plan: PlannedFile): void {
  if (!lstatSync(workspace.requested).isDirectory() || realpathSync.native(workspace.requested) !== workspace.root.path) {
    throw new Error('Workspace root changed')
  }
  checkDirectory(workspace.root)
  for (const parent of plan.parents) checkDirectory(parent)
}

function snapshotFile(path: string, links: bigint): Snapshot | null {
  const named = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (named === undefined) return null
  if (!named.isFile() || named.nlink !== links || realpathSync.native(path) !== path) {
    throw new Error(`Expected a canonical regular file without external links: ${path}`)
  }
  if (named.size > MAX_FILE_BYTES) throw new Error(`Peripheral text file exceeds ${MAX_FILE_BYTES} bytes: ${path}`)
  const fd = openSync(path, READ_FLAGS)
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!opened.isFile() || !sameVersion(named, opened)) throw new Error(`File changed while opening: ${path}`)
    const bytes = Buffer.alloc(Number(opened.size))
    for (let offset = 0; offset < bytes.length;) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset)
      if (count === 0) throw new Error(`File changed while reading: ${path}`)
      offset += count
    }
    const current = lstatSync(path, { bigint: true })
    if (!sameVersion(opened, current) || !sameVersion(opened, fstatSync(fd, { bigint: true }))) {
      throw new Error(`File changed while reading: ${path}`)
    }
    return { stat: opened, bytes }
  } finally {
    closeSync(fd)
  }
}

function checkBefore(workspace: Workspace, plan: PlannedFile): void {
  try {
    checkLocation(workspace, plan)
    const current = snapshotFile(plan.absolute, 1n)
    const before = plan.before
    const matches = before === null ? current === null
      : current !== null && sameVersion(before.stat, current.stat) && before.bytes.equals(current.bytes)
    if (!matches) throw new Error('File contents or identity changed')
  } catch (cause) {
    throw new Error(`Stale peripheral edit: ${plan.diff.path}`, { cause })
  }
}

function checkCaptured(stage: StagedFile): void {
  const original = stage.plan.before!
  const backup = snapshotFile(stage.backup, 1n)
  // Moving an entry can change ctime while preserving the file's identity and bytes.
  if (backup === null || !sameIdentity(original.stat, backup.stat) || original.stat.mode !== backup.stat.mode
    || original.stat.mtimeNs !== backup.stat.mtimeNs || !original.bytes.equals(backup.bytes)) {
    throw new Error(`Stale peripheral edit during capture: ${stage.plan.diff.path}`)
  }
}

function isOutput(stage: StagedFile, path: string, links: bigint): boolean {
  const current = snapshotFile(path, links)
  return current !== null && sameIdentity(stage.outputStat!, current.stat) && stage.plan.after.equals(current.bytes)
}

function checkStage(workspace: Workspace, stage: StagedFile): void {
  checkLocation(workspace, stage.plan)
  checkDirectory(stage.directory)
}

function restoreWithoutOverwrite(source: string, destination: string): void {
  if (!lstatSync(source).isFile()) throw new Error(`Captured entry needs manual recovery: ${source}`)
  linkSync(source, destination)
}

function rollback(workspace: Workspace, stage: StagedFile): void {
  if (!stage.captured && !stage.published) return
  checkStage(workspace, stage)
  if (stage.published) {
    if (!isOutput(stage, stage.plan.absolute, 2n)) throw new Error('Published path changed during the edit')
    renameSync(stage.plan.absolute, stage.displaced)
    // A write or replacement could have raced the check. Keep its bytes and try to put it back.
    let owned: boolean
    try { owned = isOutput(stage, stage.displaced, 2n) }
    catch { owned = false }
    if (!owned) {
      restoreWithoutOverwrite(stage.displaced, stage.plan.absolute)
      throw new Error('Published path changed during rollback')
    }
  }
  if (stage.captured) restoreWithoutOverwrite(stage.backup, stage.plan.absolute)
}

function cleanStage(workspace: Workspace, stage: StagedFile, committed: boolean): void {
  checkStage(workspace, stage)
  if (stage.captured) {
    if (committed) checkCaptured(stage)
    unlinkSync(stage.backup)
  }
  if (!committed && stage.published) {
    if (!isOutput(stage, stage.displaced, 2n)) throw new Error('Displaced output changed during cleanup')
    unlinkSync(stage.displaced)
  }
  if (stage.outputStat !== undefined) {
    if (stage.pendingProbe !== undefined) {
      if (!isOutput(stage, stage.pendingProbe, 2n)) throw new Error('Staging probe changed')
      unlinkSync(stage.pendingProbe)
    }
    const current = lstatSync(stage.output, { bigint: true })
    if (!current.isFile() || !sameIdentity(stage.outputStat, current)) throw new Error('Staged output identity changed')
    unlinkSync(stage.output)
  }
  rmdirSync(stage.directory.path)
}

function stageOutput(workspace: Workspace, plan: PlannedFile, stages: StagedFile[]): void {
  checkLocation(workspace, plan)
  const directory = directoryAt(mkdtempSync(join(dirname(plan.absolute), STAGING_PREFIX)))
  const stage: StagedFile = {
    plan, directory, output: join(directory.path, 'after'), backup: join(directory.path, 'before'),
    displaced: join(directory.path, 'displaced'), captured: false, published: false,
  }
  stages.push(stage)
  checkStage(workspace, stage)
  const mode = plan.before === null ? 0o666 : Number(plan.before.stat.mode & 0o777n)
  const fd = openSync(stage.output, 'wx', mode)
  try {
    stage.outputStat = fstatSync(fd, { bigint: true })
    writeFileSync(fd, plan.after)
    if (plan.before !== null && process.platform !== 'win32') fchmodSync(fd, mode)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  // Check support on this volume before capturing any original file.
  checkStage(workspace, stage)
  const probe = join(directory.path, 'link-probe')
  linkSync(stage.output, probe)
  stage.pendingProbe = probe
  unlinkSync(probe)
  delete stage.pendingProbe
}

function recoveryIssue(stage: StagedFile, cause: unknown): Error {
  const reason = cause instanceof Error ? cause.message : String(cause)
  return new Error(`${stage.plan.diff.path} (${stage.directory.path}): ${reason}`, { cause })
}

function applyPlan(workspace: Workspace, plans: PlannedFile[]): { fileDiffs: readonly FileDiff[] } {
  for (const plan of plans) checkBefore(workspace, plan)
  const stages: StagedFile[] = []
  try {
    for (const plan of plans) stageOutput(workspace, plan, stages)
    for (const plan of plans) checkBefore(workspace, plan)
    for (const stage of stages) {
      checkStage(workspace, stage)
      if (!isOutput(stage, stage.output, 1n)) throw new Error(`Staged output changed: ${stage.plan.diff.path}`)
      checkBefore(workspace, stage.plan)
      if (stage.plan.before !== null) {
        // Capture before publishing so even a save racing the final check keeps its bytes.
        renameSync(stage.plan.absolute, stage.backup)
        stage.captured = true
        checkCaptured(stage)
      }
      checkStage(workspace, stage)
      // A hard link publishes the complete staged file only if the target name is absent.
      linkSync(stage.output, stage.plan.absolute)
      stage.published = true
    }
    for (const stage of stages) {
      checkStage(workspace, stage)
      if (stage.captured) checkCaptured(stage)
      if (!isOutput(stage, stage.plan.absolute, 2n)) throw new Error(`Published output changed: ${stage.plan.diff.path}`)
    }
  } catch (cause) {
    const errors: Error[] = []
    for (const stage of stages.reverse()) {
      try {
        rollback(workspace, stage)
        cleanStage(workspace, stage, false)
      } catch (error) { errors.push(recoveryIssue(stage, error)) }
    }
    if (errors.length > 0) throw new PeripheralEditRecoveryError('rollback-incomplete', errors, undefined, cause)
    throw cause
  }

  const fileDiffs = plans.map(plan => plan.diff)
  const errors: Error[] = []
  for (const stage of stages) {
    try { cleanStage(workspace, stage, true) }
    catch (error) { errors.push(recoveryIssue(stage, error)) }
  }
  if (errors.length > 0) throw new PeripheralEditRecoveryError('applied-cleanup-incomplete', errors, fileDiffs)
  return { fileDiffs }
}

function previewText(value: string): string {
  // Escaping keeps exact whitespace visible and prevents bidi/format controls from altering the preview.
  return JSON.stringify(value).replace(/[\p{Cf}\p{Zl}\p{Zp}]/gu, char =>
    char.split('').map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''))
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`Expected a ${label} object`)
  return value as Record<string, unknown>
}

/**
 * Prepare a read-only preview. Apply is single-use and rolls back recoverable I/O failures.
 * Node filesystem calls leave a window for concurrent ancestor renames and process termination.
 * Incomplete recovery reports the staging paths and leaves them on disk.
 */
export function preparePeripheralEdits(workspaceRoot: string, changes: unknown): {
  preview: string
  fileDiffs: readonly Readonly<FileDiff>[]
  apply(): { fileDiffs: readonly FileDiff[] }
} {
  if (!Array.isArray(changes) || changes.length < 1 || changes.length > 6) throw new Error('Peripheral edits require 1 to 6 files')
  const requested = resolve(workspaceRoot)
  if (!lstatSync(requested).isDirectory()) throw new Error('Peripheral edits require a regular workspace directory')
  const workspace = { requested, root: directoryAt(realpathSync.native(requested)) }
  const plans: PlannedFile[] = []
  const seen = new Set<string>()
  let preview = ''
  let diffLength = 0
  function appendPreview(line: string): void {
    if (preview.length + line.length > MAX_PREVIEW_LENGTH) throw new Error(`Peripheral edit preview exceeds ${MAX_PREVIEW_LENGTH} characters`)
    preview += line
  }

  for (const change of changes) {
    const { path, edits } = record(change, 'file change')
    if (typeof path !== 'string' || /[\\:\p{Cc}\p{Cs}]/u.test(path) || path.split('/').some(part =>
      part === '' || part === '.' || part === '..' || part.toLowerCase().startsWith(STAGING_PREFIX))) {
      throw new Error('Peripheral edits require normalized workspace-relative paths')
    }
    const key = process.platform === 'win32' ? path.toLowerCase() : path
    if (seen.has(key)) throw new Error(`Duplicate peripheral edit path: ${path}`)
    seen.add(key)
    if (!Array.isArray(edits) || edits.length === 0) throw new Error(`Expected at least one edit: ${path}`)
    const absolute = workspacePath(workspace.root.path, path)
    const parents: Directory[] = []
    for (const part of path.split('/').slice(0, -1)) {
      parents.push(directoryAt(join(parents.at(-1)?.path ?? workspace.root.path, part)))
    }
    const before = snapshotFile(absolute, 1n)
    let oldText: string | null = null
    if (before !== null) {
      oldText = before.bytes.toString('utf8')
      if (NON_TEXT.test(oldText) || !Buffer.from(oldText).equals(before.bytes)) {
        throw new Error(`Peripheral edit requires a UTF-8 text file: ${path}`)
      }
    }

    appendPreview(`${preview === '' ? '' : '\n'}${before === null ? 'Create' : 'Edit'} ${previewText(path)}\n`)
    let newText = oldText ?? ''
    for (const [index, entry] of edits.entries()) {
      const replacement = record(entry, 'text edit')
      const { oldText: needle, newText: insert } = replacement
      if (typeof needle !== 'string' || typeof insert !== 'string' || NON_TEXT.test(needle) || NON_TEXT.test(insert)) {
        throw new Error(`Edit oldText and newText must be UTF-8 text: ${path}`)
      }
      if (needle.length + insert.length > MAX_PREVIEW_LENGTH) throw new Error(`Peripheral edit preview exceeds ${MAX_PREVIEW_LENGTH} characters`)
      appendPreview(`- ${previewText(needle)}\n+ ${previewText(insert)}\n`)
      if (needle === '') {
        if (before !== null || index !== 0) throw new Error(`Empty oldText is only allowed for the first edit of a new file: ${path}`)
        newText = insert
        continue
      }
      const start = newText.indexOf(needle)
      if (start === -1) throw new Error(`Edit oldText not found: ${path}`)
      if (newText.indexOf(needle, start + 1) !== -1) throw new Error(`Edit oldText is not unique: ${path}`)
      newText = newText.slice(0, start) + insert + newText.slice(start + needle.length)
    }
    if (oldText === newText) throw new Error(`Peripheral edit makes no change: ${path}`)
    diffLength += (oldText?.length ?? 0) + newText.length
    if (diffLength > 256 * 1024) throw new Error('The applied peripheral changes would exceed the desktop Diff limit')
    const after = Buffer.from(newText)
    if (after.length > MAX_FILE_BYTES) throw new Error(`Peripheral text file exceeds ${MAX_FILE_BYTES} bytes: ${path}`)
    plans.push({ diff: { path, oldText, newText }, absolute, parents, before, after })
  }

  for (const plan of plans) checkBefore(workspace, plan)
  let used = false
  return {
    preview,
    fileDiffs: plans.map(plan => ({ ...plan.diff })),
    apply() {
      if (used) throw new Error('Peripheral edit preview has already been used')
      used = true
      return applyPlan(workspace, plans)
    },
  }
}
