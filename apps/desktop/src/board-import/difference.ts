import { collectBoardPinConnections, type BoardSnapshot, type Protel2Netlist } from '@agent-desktop/desktop-host/knowledge'
import type { BoardImportDifference } from './preview-contract.js'

export function compareBoardSnapshots(
  previous: BoardSnapshot,
  next: { readonly componentRef: string; readonly part: string; readonly packageName: string; readonly netlist: Protel2Netlist },
): BoardImportDifference {
  const order = (left: string, right: string) => left === right ? 0 : left < right ? -1 : 1
  const pins = (netlist: Protel2Netlist, ref: string) => new Map(Array.from(
    collectBoardPinConnections(netlist, ref),
    ([pin, { netName, peers }]) => [pin, {
      netName,
      peers: peers.map(({ ref, pin }) => ({ ref, pin })).sort((left, right) => order(left.ref, right.ref) || order(left.pin, right.pin)),
    }],
  ))
  const identity = (netlist: Protel2Netlist, componentRef: string, part: string, packageName: string) => ({
    componentRef, part, packageName, netCount: netlist.nets.length,
    exportedPart: netlist.components.find(row => row.ref === componentRef)?.partType ?? '',
  })
  const before = pins(previous.netlist, previous.binding.componentRef)
  const after = pins(next.netlist, next.componentRef)
  return {
    before: identity(previous.netlist, previous.binding.componentRef, previous.binding.part, previous.binding.packageName),
    after: identity(next.netlist, next.componentRef, next.part, next.packageName),
    pins: [...new Set([...before.keys(), ...after.keys()])].flatMap(physicalPin => {
      const old = before.get(physicalPin) ?? null
      const current = after.get(physicalPin) ?? null
      return JSON.stringify(old) === JSON.stringify(current) ? [] : [{ physicalPin, before: old, after: current }]
    }),
  }
}
