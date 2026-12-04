import {
  KnowledgeSkillStoreError,
  KnowledgeViewError,
  readInstalledKnowledgePins,
  readProjectKnowledgeLock,
  type KnowledgeSkillStore,
  type PinViewData,
  type PinViewItem,
} from '@agent-desktop/desktop-host/knowledge'
import type { Protel2Component, Protel2Endpoint, Protel2Netlist } from '../altium-protel2.js'

interface BoardNetConnection {
  readonly netName: string
  readonly netLine: number
  readonly endpoint: Protel2Endpoint
  readonly peers: readonly Protel2Endpoint[]
}

type PackagePinMapping = Pick<PinViewItem, 'pad' | 'port' | 'functions'>

interface BoardMcuPin {
  readonly physicalPin: string
  /** null means the export contains no connection record for this pin. */
  readonly connection: BoardNetConnection | null
  readonly mapping: PackagePinMapping | null
}

interface UnavailableKnowledge {
  readonly status: 'unavailable'
  readonly code: string
  readonly detail?: string
}

type BoardMcuKnowledge = UnavailableKnowledge | (Pick<PinViewData, 'device' | 'pack'> & { readonly status: 'resolved' })

export type BoardMcuConnections =
  | { readonly status: 'component-missing'; readonly ref: string }
  | {
    readonly status: 'ready'
    readonly component: Protel2Component
    readonly knowledge: BoardMcuKnowledge
    readonly pins: readonly BoardMcuPin[]
  }

function readProjectPins(workspaceRoot: string, store: KnowledgeSkillStore): PinViewData | UnavailableKnowledge {
  const lock = readProjectKnowledgeLock(workspaceRoot)
  if (lock.status === 'invalid') {
    return { status: 'unavailable', code: 'project_knowledge_invalid', ...(lock.problem ? { detail: lock.problem } : {}) }
  }
  const mcuPins = lock.skills.filter(pin => pin.skillId.startsWith('kb-mcu-'))
  if (mcuPins.length > 1) return { status: 'unavailable', code: 'project_mcu_skill_ambiguous' }
  const pin = mcuPins[0]
  if (pin === undefined || lock.part === undefined || lock.packageName === undefined) {
    return { status: 'unavailable', code: 'project_knowledge_unbound' }
  }
  try {
    return readInstalledKnowledgePins(store, pin, { part: lock.part, packageName: lock.packageName })
  } catch (error) {
    return {
      status: 'unavailable',
      code: error instanceof KnowledgeSkillStoreError || error instanceof KnowledgeViewError ? error.code : 'project_pin_read_failed',
      detail: error instanceof Error ? error.message : String(error),
    }
  }
}

/** Maps the component selected by the caller to the exact MCU part and package in the project lock. */
export function readBoardMcuConnections(
  netlist: Protel2Netlist,
  selectedRef: string,
  workspaceRoot: string,
  store: KnowledgeSkillStore,
): BoardMcuConnections {
  const component = netlist.components.find(row => row.ref === selectedRef)
  if (component === undefined) return { status: 'component-missing', ref: selectedRef }

  const connections = new Map<string, BoardNetConnection>()
  for (const net of netlist.nets) {
    for (const endpoint of net.endpoints) {
      if (endpoint.ref !== selectedRef) continue
      connections.set(endpoint.pin, {
        netName: net.name, netLine: net.line, endpoint, peers: net.endpoints.filter(peer => peer !== endpoint),
      })
    }
  }

  const mappings = new Map<string, PackagePinMapping | null>()
  const projectPins = readProjectPins(workspaceRoot, store)
  let knowledge: BoardMcuKnowledge
  if ('status' in projectPins) {
    knowledge = projectPins
  } else {
    knowledge = { status: 'resolved', device: projectPins.device, pack: projectPins.pack }
    for (const { number, pad, port, functions } of projectPins.pins) {
      const physicalPin = String(number)
      const mapping = { pad, ...(port === undefined ? {} : { port }), functions }
      // Duplicate package rows cannot establish a unique pad for that physical pin.
      mappings.set(physicalPin, mappings.has(physicalPin) ? null : mapping)
    }
  }

  const physicalPins = new Set([...connections.keys(), ...mappings.keys()])
  const pins = Array.from(physicalPins, physicalPin => ({
    physicalPin,
    connection: connections.get(physicalPin) ?? null,
    mapping: mappings.get(physicalPin) ?? null,
  }))
  return { status: 'ready', component, knowledge, pins }
}
