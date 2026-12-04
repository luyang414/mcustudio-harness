import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, extname, win32 } from 'node:path'
import type { KnowledgeSkillStore } from '@agent-desktop/desktop-host/knowledge'
import { parseAltiumProtel2 } from '../altium-protel2.js'
import { readProjectDetailsSnapshot } from '../project-config.js'
import type { ProjectBuildTarget } from '../project-details.js'
import { inspectProjectBuildTargets } from '../project-mcu.js'
import { readBoardMcuConnections } from './mcu-connections.js'
import type { BoardImportContext, BoardImportFields, BoardImportReview } from './preview-contract.js'

export const emptyBoardImportFields: BoardImportFields = {
  target: null, componentRef: '', boardName: '', boardRevision: '', scopeConfirmed: false,
}

async function readSource(path: string, extension: string, maxBytes: number) {
  if (extname(path).toLowerCase() !== extension) throw new Error(`请选择 ${extension.toUpperCase()} 文件。`)
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size === 0 || before.size > maxBytes) throw new Error('所选文件为空、过大或不可作为普通文件读取。')
    // Bound the read after opening, even if another process grows the file.
    const buffer = Buffer.alloc(before.size + 1)
    let bytesRead = 0
    while (bytesRead < buffer.length) {
      const chunk = await handle.read({ buffer, offset: bytesRead, length: buffer.length - bytesRead })
      if (chunk.bytesRead === 0) break
      bytesRead += chunk.bytesRead
    }
    const after = await handle.stat()
    if (bytesRead !== before.size || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new Error('所选文件在读取时已变更，请重新选择。')
    }
    const bytes = buffer.subarray(0, bytesRead)
    return { bytes, fileName: basename(path), sha256: createHash('sha256').update(bytes).digest('hex') }
  } finally {
    await handle.close()
  }
}

export async function loadBoardNetlist(path: string) {
  const src = await readSource(path, '.net', 8 * 1024 * 1024)
  return { ...src, netlist: parseAltiumProtel2(src.bytes) }
}

export async function loadBoardReport(path: string, netlistName: string) {
  const src = await readSource(path, '.txt', 256 * 1024)
  const encoding = src.bytes[0] === 0xff && src.bytes[1] === 0xfe ? 'utf-16le'
    : src.bytes[0] === 0xfe && src.bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  const text = new TextDecoder(encoding).decode(src.bytes)
  const blocks = text.split(/^\s*Output\s*:/gmu).slice(1)
  const scopes = blocks.flatMap(block => {
    if (!/^\s*Type\s*:\s*Protel2Netlist\s*$/imu.test(block)) return []
    const files = [...block.matchAll(/^\s*Generated File\[([^\r\n]+)\]\s*$/gmu)]
    if (!files.some(([, file]) => win32.basename(file!).toLowerCase() === netlistName.toLowerCase())) return []
    const from = /^\s*From\s*:\s*([^\r\n]+)/imu.exec(block)?.[1] ?? ''
    if (/^Project\s+\[[^\]]+\.PrjPcb\]/iu.test(from)) return ['project'] as const
    if (/^(?:Document|Current Document)\b/iu.test(from) || /\.SchDoc\]/iu.test(from)) return ['document'] as const
    return ['unknown'] as const
  })
  // Any matching single-sheet output takes precedence over a project claim.
  const scope = scopes.includes('document') ? 'document' : scopes.length === 1 && scopes[0] === 'project' ? 'project' : 'unknown'
  return { ...src, scope } as const
}

export type BoardNetlistSource = Awaited<ReturnType<typeof loadBoardNetlist>>
export type BoardReportSource = Awaited<ReturnType<typeof loadBoardReport>>

function packageCode(text: string): string | undefined {
  const match = /^(LQFP|TQFP|QFN|LQFN|DFN|SOP|SSOP|TSSOP|WLCSP|BGA)[ -]?(\d+)(?:\b|_|-)/iu.exec(text.trim())
  return match === null ? undefined : `${match[1]!.toUpperCase()}${match[2]}`
}

function sameTarget(left: ProjectBuildTarget, right: ProjectBuildTarget | null): boolean {
  return left.path === right?.path && left.toolchain === right.toolchain && left.selector === right.selector
}

function boardText(value: string): boolean {
  // oxlint-disable-next-line no-control-regex -- project labels are single-line values.
  return value.trim() !== '' && value.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value)
}

export function reviewBoardImport(
  source: BoardNetlistSource,
  report: BoardReportSource | undefined,
  input: BoardImportContext & BoardImportFields,
  store: KnowledgeSkillStore,
): BoardImportReview {
  const { projectRoot, detailsRevision } = input
  const snapshot = readProjectDetailsSnapshot(projectRoot)
  if (snapshot.detailsRevision !== detailsRevision) throw new Error('工程配置已变更，请重新读取后核对。')
  const hardware = snapshot.details.hardware
  const confirmedHardware = hardware?.part && hardware.packageName ? hardware : null
  const targets = inspectProjectBuildTargets(projectRoot)
  const target = targets.find(row => sameTarget(row, input.target))
  const connections = input.componentRef === '' ? null : readBoardMcuConnections(source.netlist, input.componentRef, projectRoot, store)
  const component = connections?.status === 'ready' ? connections.component : undefined
  const footprint = component === undefined ? undefined : packageCode(component.footprint) ?? packageCode(component.description)
  const packageName = confirmedHardware === null ? undefined : packageCode(confirmedHardware.packageName)
  const componentProblem = footprint !== undefined && packageName !== undefined && footprint !== packageName
    ? `${component!.ref} 的网表封装为 ${footprint}，工程 MCU 封装为 ${packageName}。` : undefined
  let targetProblem: string | undefined
  if (input.target !== null && (target === undefined || input.target.part !== undefined && input.target.part !== target.part)) {
    targetProblem = '构建目标已变更或不可用，请重新选择。'
  } else if (target?.part && confirmedHardware !== null && !/x/iu.test(target.part)
    && !target.part.toLowerCase().startsWith('generic') && target.part.toLowerCase() !== confirmedHardware.part.toLowerCase()) {
    targetProblem = `构建目标器件为 ${target.part}，工程已确认的 MCU 为 ${confirmedHardware.part}。`
  }
  const scopeBasis = report?.scope === 'document' ? 'document-report' : !input.scopeConfirmed ? 'unknown'
    : report === undefined ? 'user-confirmed' : report.scope === 'project' ? 'project-report' : 'unknown'
  const scope = scopeBasis === 'document-report' ? 'document' : scopeBasis === 'unknown' ? 'unknown' : 'project'
  const allowedConnections = componentProblem !== undefined && connections?.status === 'ready' ? {
    ...connections,
    knowledge: { status: 'unavailable' as const, code: 'board_component_conflict' },
    pins: connections.pins.flatMap(row => row.connection === null ? [] : [{ ...row, mapping: null }]),
  } : connections
  if (readProjectDetailsSnapshot(projectRoot).detailsRevision !== detailsRevision) {
    throw new Error('工程配置已变更，请重新读取后核对。')
  }
  return {
    hardware: confirmedHardware, targets, connections: allowedConnections, scope, scopeBasis,
    ...(targetProblem === undefined ? {} : { targetProblem }),
    ...(componentProblem === undefined ? {} : { componentProblem }),
    ready: scope === 'project' && component !== undefined && componentProblem === undefined && target !== undefined
      && targetProblem === undefined && confirmedHardware !== null && boardText(input.boardName) && boardText(input.boardRevision),
  }
}
