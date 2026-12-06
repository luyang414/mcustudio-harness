import {
  inspectProjectBuildTargets, readBoardBuildTarget, readStoredBoard, sameBuildTarget,
  type BoardNetlistSource, type BoardReportSource, type Protel2Component,
} from '@mcustudio/board'
import type { KnowledgeSkillStore } from '@mcustudio/desktop-host/knowledge'
import { readProjectDetailsSnapshot } from '../project-config.js'
import { compareBoardSnapshots } from './difference.js'
import { matchesLockedBuildDevice, readBoardMcuConnections } from './mcu-connections.js'
import type { BoardImportContext, BoardImportFields, BoardImportReview } from './preview-contract.js'

export const emptyBoardImportFields: BoardImportFields = {
  target: null, componentRef: '', boardName: '', boardRevision: '', scopeConfirmed: false,
}

function packageCode(text: string): string | undefined {
  const match = /^(LQFP|TQFP|QFN|LQFN|DFN|SOP|SSOP|TSSOP|WLCSP|BGA)[ -]?(\d+)(?:\b|_|-)/iu.exec(text.trim())
  return match === null ? undefined : `${match[1]!.toUpperCase()}${match[2]}`
}

function boardText(value: string): boolean {
  // oxlint-disable-next-line no-control-regex -- project labels are single-line values.
  return value.trim() !== '' && value.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value)
}

function matchesBuildPart(declaredPart: string, confirmedPart: string): boolean {
  const declared = declaredPart.toLowerCase()
  const confirmed = confirmedPart.toLowerCase()
  if (declared === confirmed || declared.startsWith('generic')) return true
  const family = /^([a-z]+[0-9][a-z0-9]*[0-9])x+$/u.exec(declared)?.[1]
  return family !== undefined && confirmed.startsWith(family)
}

export function suggestBoardComponent(
  components: readonly Protel2Component[],
  hardware: BoardImportReview['hardware'],
): string | undefined {
  if (hardware === null) return undefined
  const packageName = packageCode(hardware.packageName)
  if (packageName === undefined) return undefined
  const candidates = components.filter(component => !component.partType.trim().toLowerCase().startsWith('generic')
    && matchesBuildPart(component.partType.trim(), hardware.part)
    && (packageCode(component.footprint) ?? packageCode(component.description)) === packageName)
  return candidates.length === 1 ? candidates[0]?.ref : undefined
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
  const targets = inspectProjectBuildTargets(projectRoot).filter(row => readBoardBuildTarget(row) !== undefined)
  const target = targets.find(row => sameBuildTarget(row, input.target))
  const connections = input.componentRef === '' ? null : readBoardMcuConnections(source.netlist, input.componentRef, projectRoot, store)
  const component = connections?.status === 'ready' ? connections.component : undefined
  const footprint = component === undefined ? undefined : packageCode(component.footprint) ?? packageCode(component.description)
  const packageName = confirmedHardware === null ? undefined : packageCode(confirmedHardware.packageName)
  const exportedPart = component?.partType.trim() ?? ''
  // Free-form symbol labels are not part numbers. A device-like identifier must agree with the project.
  const explicitPart = /^(?=[a-z0-9.-]*\d)[a-z][a-z0-9.-]+$/iu.test(exportedPart)
    && packageCode(exportedPart) === undefined
    && !/^(?:mcu|uc|cpu|ic|soc|dut)(?:[-.]?\d+|[-.]?\d+pin)$/iu.test(exportedPart)
  let componentProblem = footprint !== undefined && packageName !== undefined && footprint !== packageName
    ? `${component!.ref} 的网表封装为 ${footprint}，工程 MCU 封装为 ${packageName}。` : undefined
  if (componentProblem === undefined && explicitPart && confirmedHardware !== null
    && !matchesBuildPart(exportedPart, confirmedHardware.part)
    && !matchesLockedBuildDevice(projectRoot, store, confirmedHardware, exportedPart)) {
    componentProblem = `${input.componentRef} 的网表器件为 ${exportedPart}，工程已确认的 MCU 为 ${confirmedHardware.part}。`
  }
  let targetProblem: string | undefined
  if (input.target !== null && (target === undefined || input.target.part !== undefined && input.target.part !== target.part)) {
    targetProblem = '构建目标已变更或不可用，请重新选择。'
  } else if (target?.part && confirmedHardware !== null
    && !matchesBuildPart(target.part, confirmedHardware.part)
    && !matchesLockedBuildDevice(projectRoot, store, confirmedHardware, target.part)) {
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
  const previous = snapshot.details.boardBinding === undefined || component === undefined || confirmedHardware === null
    ? undefined : readStoredBoard(projectRoot, snapshot.details.boardBinding)
  return {
    hardware: confirmedHardware, targets, connections: allowedConnections, scope, scopeBasis,
    ...(target === undefined ? {} : { selectedTarget: target }),
    ...(previous?.status === 'unavailable' ? { previousSnapshotUnavailable: true as const } : {}),
    ...(previous?.status !== 'ready' || confirmedHardware === null ? {} : {
      difference: compareBoardSnapshots(previous, { ...confirmedHardware, componentRef: input.componentRef, netlist: source.netlist }),
    }),
    ...(targetProblem === undefined ? {} : { targetProblem }),
    ...(componentProblem === undefined ? {} : { componentProblem }),
    ready: scope === 'project' && component !== undefined && componentProblem === undefined && target !== undefined
      && targetProblem === undefined && confirmedHardware !== null && boardText(input.boardName) && boardText(input.boardRevision),
  }
}
