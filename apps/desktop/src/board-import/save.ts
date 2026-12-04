import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  BOARD_DIRECTORY, BOARD_FACTS_LIMIT, BOARD_SNAPSHOT_FORMAT, boardDigest, boardSnapshotDirectory,
  inspectProjectBuildTargets, readBoardBinding, sameBuildTarget, type BoardBinding, type BoardSnapshotMetadata,
} from '@agent-desktop/desktop-host/knowledge'
import { saveProjectBoardBinding } from '../project-config.js'
import type { BoardNetlistSource, BoardReportSource } from './preview.js'
import type { BoardImportContext, BoardImportFields, BoardImportReview } from './preview-contract.js'

export function saveBoardImport(
  source: BoardNetlistSource,
  report: BoardReportSource | undefined,
  input: BoardImportContext & BoardImportFields,
  review: BoardImportReview,
): BoardBinding {
  const { hardware, scopeBasis, selectedTarget } = review
  if (!review.ready || hardware === null || selectedTarget === undefined
    || (scopeBasis !== 'user-confirmed' && scopeBasis !== 'project-report')) throw new Error('板卡确认条件已变更，请重新核对。')
  const facts = JSON.stringify(source.netlist)
  if (Buffer.byteLength(facts) > BOARD_FACTS_LIMIT) throw new Error('解析后的网表超过快照大小限制。')
  const metadata: BoardSnapshotMetadata = {
    format: BOARD_SNAPSHOT_FORMAT, parserVersion: 'protel2/1', eda: 'Altium Designer',
    edaVersion: null, exportEntry: scopeBasis === 'user-confirmed' ? 'Netlist For Project' : null,
    exportOptions: null, assemblyVariant: null, netlistFormat: 'Protel2', exportScope: 'project', scopeBasis,
    source: { fileName: source.fileName, sha256: source.sha256 }, factsSha256: boardDigest(facts),
    ...(report === undefined ? {} : { report: { fileName: report.fileName, sha256: report.sha256 } }),
  }
  const metadataBytes = JSON.stringify(metadata, null, 2)
  const binding = readBoardBinding({
    name: input.boardName.trim(), revision: input.boardRevision.trim(), componentRef: input.componentRef,
    ...hardware, target: selectedTarget, snapshotId: randomUUID(), fingerprint: boardDigest(metadataBytes),
  })
  if (binding === undefined) throw new Error('板卡或构建目标字段无效。')

  const root = realpathSync.native(input.projectRoot)
  let directory = root
  const identity = (path: string) => {
    const stats = lstatSync(path, { bigint: true })
    if (!stats.isDirectory() || realpathSync.native(path) !== path) throw new Error('板卡快照目录必须位于工程内。')
    return { path, dev: stats.dev, ino: stats.ino }
  }
  const parents = [identity(root)]
  for (const segment of BOARD_DIRECTORY) {
    directory = join(directory, segment)
    try { mkdirSync(directory) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
    parents.push(identity(directory))
  }
  const assertParents = () => {
    for (const expected of parents) {
      const current = identity(expected.path)
      if (current.dev !== expected.dev || current.ino !== expected.ino) throw new Error('板卡快照目录已变更。')
    }
  }
  assertParents()
  const temporary = join(directory, `.staging-${binding.snapshotId}`)
  const final = boardSnapshotDirectory(root, binding.snapshotId)
  const files = [
    { name: 'source.net', contents: source.bytes },
    { name: 'netlist.json', contents: facts },
    { name: 'metadata.json', contents: metadataBytes },
    ...(report === undefined ? [] : [{ name: 'status-report.txt', contents: report.bytes }]),
  ]
  mkdirSync(temporary)
  const stage = identity(temporary)
  const assertStage = () => {
    assertParents()
    const current = identity(stage.path)
    if (current.dev !== stage.dev || current.ino !== stage.ino) throw new Error('板卡快照暂存目录已变更。')
  }
  let published = false
  try {
    for (const { name, contents } of files) {
      assertStage()
      writeFileSync(join(temporary, name), contents, { flag: 'wx', flush: true })
    }
    const targets = inspectProjectBuildTargets(root).filter(row => sameBuildTarget(row, binding.target))
    if (targets.length !== 1 || targets[0]?.part !== binding.target.part) throw new Error('构建目标已变更，请重新核对。')
    assertStage()
    renameSync(temporary, final)
    published = true
    saveProjectBoardBinding(root, binding, input.detailsRevision)
  } catch (error) {
    // Remove only our unpublished stage. A complete snapshot can safely remain unreferenced.
    if (!published) {
      try {
        assertStage()
        for (const { name } of files) {
          const file = join(temporary, name)
          if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) unlinkSync(file)
        }
        rmdirSync(temporary)
      } catch { /* Preserve the original error. */ }
    }
    throw error
  }
  return binding
}
