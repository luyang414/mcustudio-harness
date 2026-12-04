import type { KnowledgeSkillPin, KnowledgeSnapshot } from '../knowledge/project-lock.js'
import { collectBoardPinConnections } from './altium-protel2.js'
import { sameBuildTarget } from './build-targets.js'
import { BOARD_DIRECTORY, readBoardBuildTarget, type ProjectBoard } from './snapshot.js'

function boardSummary(board: Extract<ProjectBoard, { status: 'ready' }>) {
  const { binding, metadata, netlist } = board
  return {
    ...binding,
    netCount: netlist.nets.length,
    source: { ...metadata.source, projectPath: [...BOARD_DIRECTORY, binding.snapshotId, 'source.net'].join('/') },
    scopeBasis: metadata.scopeBasis,
  }
}

export function boardContext(board: ProjectBoard): string | undefined {
  if (board.status === 'unbound') return undefined
  if (board.status !== 'ready') return `Current project board binding unavailable (${board.reason}). Do not use earlier board evidence for the current target.`
  const { name, revision, part, packageName, target, componentRef, snapshotId } = board.binding
  return 'Current saved project board (data): ' + JSON.stringify({ name, revision, componentRef, part, packageName, target, snapshotId })
    + '. For board wiring, establish the actual firmware build target first. Then use mcu_board with its toolchain, path and selector.'
    + ' Use only a matching receipt. Query the session-pinned MCU package separately for the pad and alternate functions.'
}

export function sessionBoardTool(
  current: () => ProjectBoard | undefined,
  knowledge: KnowledgeSnapshot | undefined,
  availablePins: readonly KnowledgeSkillPin[],
) {
  const pageSize = 20
  const query = (input: unknown) => {
    const target = readBoardBuildTarget(input)
    if (target === undefined || input === null || typeof input !== 'object') throw new Error('mcu_board requires toolchain, project-relative path and selector.')
    const pin = 'physicalPin' in input ? input.physicalPin : undefined
    const offset = 'offset' in input ? input.offset : 0
    if (pin !== undefined && (typeof pin !== 'string' || pin === '' || pin.length > 256)
      || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid mcu_board physicalPin or offset.')
    const board = current()
    if (board === undefined || board.status === 'unbound') return { status: 'unbound' }
    if (board.status !== 'ready') return { status: board.status, reason: board.reason, snapshotId: board.binding?.snapshotId }
    if (!sameBuildTarget(board.binding.target, target)) {
      return { status: 'inapplicable', reason: 'target-mismatch', boundTarget: board.binding.target }
    }
    const summary = boardSummary(board)
    const pins = collectBoardPinConnections(board.netlist, summary.componentRef)
    const mcuKnowledge = availablePins.filter(value => value.skillId.startsWith('kb-mcu-'))
    const knowledgePin = knowledge?.part === summary.part && knowledge.packageName === summary.packageName && mcuKnowledge.length === 1
      ? mcuKnowledge[0] : undefined
    const base = { status: 'ok', board: summary, knowledgePin: knowledgePin ?? null }
    if (pin === undefined) {
      return {
        ...base,
        pins: [...pins.values()].slice(offset, offset + pageSize).map(row => ({
          physicalPin: row.endpoint.pin, pinLine: row.endpoint.line, netName: row.netName.slice(0, 256),
          netLine: row.netLine, peerCount: row.peers.length,
        })),
        nextOffset: offset + pageSize < pins.size ? offset + pageSize : null,
      }
    }
    const connection = pins.get(pin)
    return {
      ...base, physicalPin: pin, connection: connection === undefined ? null : {
        netName: connection.netName.slice(0, 256), netLine: connection.netLine, pinLine: connection.endpoint.line,
        peers: connection.peers.slice(offset, offset + pageSize).map(({ ref, pin, line }) => ({ ref, pin, line })),
        nextOffset: offset + pageSize < connection.peers.length ? offset + pageSize : null,
      },
      coverage: 'A missing connection record is unknown. The export does not establish live wiring.',
    }
  }
  return {
    name: 'mcu_board',
    label: 'Read Project Board',
    description: 'Read verified Altium netlist facts for the actual build target. Without physicalPin, page through exported MCU pins. With physicalPin, page through its peer endpoints. Look up GPIO and alternate functions in the pinned MCU knowledge package.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['toolchain', 'path', 'selector'],
      properties: {
        toolchain: { type: 'string', maxLength: 256 }, path: { type: 'string', maxLength: 1024 },
        selector: { type: ['string', 'null'], maxLength: 256 },
        physicalPin: { type: 'string', minLength: 1, maxLength: 256 },
        offset: { type: 'integer', minimum: 0 },
      },
    } as never,
    async execute(_toolCallId: string, input: unknown, signal?: AbortSignal) {
      signal?.throwIfAborted()
      const receipt = query(input)
      return { content: [{ type: 'text' as const, text: JSON.stringify(receipt) }], details: receipt }
    },
  }
}
