import { randomUUID } from 'node:crypto'
import { basename, win32 } from 'node:path'
import {
  BOARD_IMPORT_CHUNK_BYTES, codingBoardBindingProposalAt, isBoardImportPath,
  type CodingBoardBindingProposal, type CodingBoardImportChunk, type CodingBoardImportView,
} from '@mcustudio/desktop-protocol'
import {
  collectBoardPinConnections, inspectProjectBuildTargets, loadBoardNetlist, readBoardBuildTarget, sameBuildTarget,
  type BoardNetlistSource,
} from '@mcustudio/board'
import { readInstalledProjectDevice, readProjectKnowledgeLock, type KnowledgeSkillStore } from '../knowledge/index.js'
import { readProjectConfig } from '../project-config.js'

export interface SessionNetlist {
  readonly view: CodingBoardImportView
  readonly source?: BoardNetlistSource
}

export async function previewSessionNetlist(path: string): Promise<SessionNetlist> {
  const id = randomUUID()
  const fileName = (/^[a-z]:/iu.test(path) ? win32.basename(path) : basename(path)).slice(0, 256)
  try {
    if (!isBoardImportPath(path)) throw new Error('invalid path')
    const source = await loadBoardNetlist(path)
    return { source, view: { id, fileName, status: 'ready', componentCount: source.netlist.components.length, netCount: source.netlist.nets.length } }
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code
    const line = cause instanceof Error ? /^Protel2 line (\d+):/u.exec(cause.message)?.[1] : undefined
    const message = code === 'ENOENT' ? '找不到网表，请核对路径。'
      : line === undefined ? '无法读取或解析此网表，请核对文件并确认导出格式为 Altium Protel2。'
      : `第 ${line} 行不符合 Altium Protel2 格式，请核对导出文件。`
    return { view: { id, fileName, status: 'error', message } }
  }
}

export function sessionNetlistChunk(draft: SessionNetlist, index: number): CodingBoardImportChunk | undefined {
  const source = draft.source
  const offset = BOARD_IMPORT_CHUNK_BYTES * index
  if (source === undefined || !Number.isSafeInteger(index) || offset < 0 || offset >= source.bytes.length) return undefined
  return { fileName: source.fileName, sha256: source.sha256, size: source.bytes.length,
    base64: source.bytes.subarray(offset, offset + BOARD_IMPORT_CHUNK_BYTES).toString('base64') }
}

export function netlistContext(draft: SessionNetlist, savedSourceDigest?: string): string {
  const view = draft.view
  const summary = 'Session Altium netlist preview (data): ' + JSON.stringify(view.status === 'ready'
    ? { ...view, id: undefined, bindingProposal: undefined, savedBinding: undefined } : { ...view, id: undefined })
  if (view.status === 'error') return summary + '. Explain the parse failure and ask for a corrected local path or Altium Protel2 export.'
  const sameSourceSaved = view.savedBinding !== undefined
    || savedSourceDigest !== undefined && savedSourceDigest === draft.source?.sha256
  return summary
    + (sameSourceSaved ? '. The project has a saved binding from the same source. Use mcu_board for applicable build targets.'
      : view.bindingProposal !== undefined
        ? '. A board binding proposal was prepared. Follow the altium-board-import Skill if the user requests an update or retry.'
        : '. For connection questions use mcu_netlist. For board import or binding follow the altium-board-import Skill.')
    + ' Never treat unlisted pins as NC. Resolve GPIO and alternate functions separately with the confirmed device and package.'
}

export function sessionBoardBindingTool(deps: {
  workspaceRoot: string
  store: KnowledgeSkillStore | undefined
  current: () => SessionNetlist | undefined
  canPrepare: () => boolean
  publish: (draft: SessionNetlist, proposal: CodingBoardBindingProposal) => boolean
}) {
  const label = { type: 'string', minLength: 1, maxLength: 256 }
  const run = (input: Record<string, unknown>) => {
    const draft = deps.current()
    if (draft?.view.status !== 'ready' || draft.source === undefined) throw new Error('当前会话没有解析成功的 Altium 网表。')
    const { detailsRevision } = readProjectConfig(deps.workspaceRoot)
    const lock = readProjectKnowledgeLock(deps.workspaceRoot)
    const hardware = lock.status === 'invalid' || lock.part === undefined || lock.packageName === undefined
      ? null : { part: lock.part, packageName: lock.packageName }
    const targets = inspectProjectBuildTargets(deps.workspaceRoot).filter(row => readBoardBuildTarget(row) !== undefined)
    if (Object.keys(input).length === 0) {
      const pins = lock.skills.filter(pin => pin.skillId.startsWith('kb-mcu-'))
      let deviceAlias: string | undefined
      if (hardware !== null && pins.length === 1 && deps.store !== undefined) {
        try { deviceAlias = readInstalledProjectDevice(deps.store, pins[0]!, hardware) } catch { /* No verified alias. */ }
      }
      return { status: 'candidates', fileName: draft.source.fileName, hardware, deviceAlias, targets, canPrepare: deps.canPrepare() }
    }
    if (!deps.canPrepare()) throw new Error('当前会话无法提交板卡确认卡。')
    if (hardware === null || detailsRevision === undefined) throw new Error('请在工程资料中确认 MCU 完整料号和封装。')
    const requested = readBoardBuildTarget(input['target'])
    const target = requested === undefined ? undefined
      : targets.find(row => sameBuildTarget(row, requested) && (requested.part === undefined || requested.part === row.part))
    if (target === undefined) throw new Error('构建目标已变更或不可用，请重新核对。')
    const proposal = codingBoardBindingProposalAt({
      id: randomUUID(), detailsRevision, target, componentRef: input['componentRef'],
      boardName: input['boardName'], boardRevision: input['boardRevision'],
    }, 'mcu_prepare_board_binding')
    if (!draft.source.netlist.components.some(row => row.ref === proposal.componentRef)) {
      throw new Error('当前网表中没有此位号，请重新核对。')
    }
    if (!deps.publish(draft, proposal)) throw new Error('会话或网表预览已切换。')
    return { status: 'awaiting-confirmation', proposalId: proposal.id }
  }
  return {
    name: 'mcu_prepare_board_binding',
    label: 'Prepare Board Binding',
    description: 'Read confirmed project hardware and build targets with an empty object. Provide all four fields to prepare a confirmation card for the current Altium netlist. Only the user can confirm and save.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        componentRef: label, boardName: label, boardRevision: label,
        target: {
          type: 'object', additionalProperties: false, required: ['path', 'toolchain', 'selector'],
          properties: {
            path: { ...label, maxLength: 1024 }, toolchain: label, selector: { type: ['string', 'null'] }, part: label,
          },
        },
      },
    } as never,
    async execute(_toolCallId: string, input: Record<string, unknown>, signal?: AbortSignal) {
      signal?.throwIfAborted()
      const receipt = run(input)
      return { content: [{ type: 'text' as const, text: JSON.stringify(receipt) }], details: receipt }
    },
  }
}

export function sessionNetlistTool(current: () => SessionNetlist | undefined) {
  const pageSize = 20
  const query = (input: { ref?: string; partType?: string; physicalPin?: string; offset?: number }) => {
    const draft = current()
    const source = draft?.source
    if (source === undefined) return draft?.view ?? { status: 'unavailable' }
    const { ref, partType, physicalPin, offset = 0 } = input
    if (ref !== undefined && (typeof ref !== 'string' || ref.length === 0 || ref.length > 256)
      || partType !== undefined && (ref !== undefined || typeof partType !== 'string' || partType.trim() === '' || partType.length > 256)
      || physicalPin !== undefined && (ref === undefined || typeof physicalPin !== 'string' || physicalPin.length === 0 || physicalPin.length > 256)
      || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid mcu_netlist ref, partType, physicalPin or offset.')
    const base = { status: 'preview', fileName: source.fileName, sha256: source.sha256 }
    const nextOffset = (length: number) => offset + pageSize < length ? offset + pageSize : null
    if (ref === undefined) {
      const filter = partType?.trim().toLowerCase()
      const components = filter === undefined ? source.netlist.components
        : source.netlist.components.filter(item => item.partType.toLowerCase().includes(filter))
      return {
        ...base, components: components.slice(offset, offset + pageSize).map(({ ref, partType, footprint, line }) =>
          ({ ref: ref.slice(0, 256), partType: partType.slice(0, 256), footprint: footprint.slice(0, 256), line })),
        nextOffset: nextOffset(components.length),
      }
    }
    const component = source.netlist.components.find(item => item.ref === ref)
    if (component === undefined) return { ...base, component: null }
    const pins = collectBoardPinConnections(source.netlist, ref)
    const connection = physicalPin === undefined ? undefined : pins.get(physicalPin)
    const pinView = (row: NonNullable<typeof connection>) => ({
      physicalPin: row.endpoint.pin.slice(0, 256), pinLine: row.endpoint.line,
      netName: row.netName.slice(0, 256), netLine: row.netLine, peerCount: row.peers.length,
    })
    const coverage = 'Missing records leave the pin connection unknown.'
    if (physicalPin === undefined) return {
      ...base, ref, coverage, pins: [...pins.values()].slice(offset, offset + pageSize).map(pinView), nextOffset: nextOffset(pins.size),
    }
    return {
      ...base, ref, physicalPin, coverage, connection: connection === undefined ? null : {
        ...pinView(connection),
        peers: connection.peers.slice(offset, offset + pageSize).map(({ ref, pin, line }) => ({ ref: ref.slice(0, 256), pin: pin.slice(0, 256), line })),
        nextOffset: nextOffset(connection.peers.length),
      },
    }
  }
  return {
    name: 'mcu_netlist',
    label: 'Read Session Netlist',
    description: 'Read the Altium Protel2 netlist already parsed in this MCU session. List components with an optional partType substring, or provide ref to list physical pins, and physicalPin to list peers. Results page with offset. Cannot read files.',
    parameters: {
      type: 'object', additionalProperties: false,
      properties: {
        ref: { type: 'string', minLength: 1, maxLength: 256 },
        partType: { type: 'string', minLength: 1, maxLength: 256 },
        physicalPin: { type: 'string', minLength: 1, maxLength: 256 },
        offset: { type: 'integer', minimum: 0 },
      },
    } as never,
    async execute(_toolCallId: string, input: Parameters<typeof query>[0], signal?: AbortSignal) {
      signal?.throwIfAborted()
      const receipt = query(input)
      return { content: [{ type: 'text' as const, text: JSON.stringify(receipt) }], details: receipt }
    },
  }
}
