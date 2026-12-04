export interface Protel2Component {
  readonly ref: string
  readonly footprint: string
  readonly partType: string
  readonly description: string
  readonly line: number
}

export interface Protel2Endpoint {
  readonly ref: string
  readonly pin: string
  /** Uninterpreted Altium pin annotation, including any electrical type. */
  readonly details: string
  readonly line: number
}

export interface Protel2Net {
  readonly name: string
  readonly line: number
  readonly endpoints: readonly Protel2Endpoint[]
}

export interface Protel2Netlist {
  readonly format: 'protel2'
  readonly encoding: 'utf-8' | 'gb18030'
  readonly components: readonly Protel2Component[]
  readonly nets: readonly Protel2Net[]
}

export function collectBoardPinConnections(netlist: Protel2Netlist, ref: string) {
  const connections = new Map<string, {
    netName: string
    netLine: number
    endpoint: Protel2Endpoint
    peers: readonly Protel2Endpoint[]
  }>()
  for (const net of netlist.nets) {
    for (const endpoint of net.endpoints) {
      if (endpoint.ref === ref) connections.set(endpoint.pin, {
        netName: net.name, netLine: net.line, endpoint, peers: net.endpoints.filter(peer => peer !== endpoint),
      })
    }
  }
  return connections
}

const header = 'PROTEL NETLIST 2.0'

function decode(bytes: Uint8Array): { text: string; encoding: Protel2Netlist['encoding'] } {
  // A UTF-8 BOM declares the encoding. Honor it even if the remaining bytes are invalid.
  const hasUtf8Bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  const encodings = hasUtf8Bom ? ['utf-8'] as const : ['utf-8', 'gb18030'] as const
  for (const encoding of encodings) {
    try {
      return { text: new TextDecoder(encoding, { fatal: true }).decode(bytes), encoding }
    } catch {
      // Try the legacy encoding used by the verified Puya exports.
    }
  }
  throw new Error('Unsupported Protel2 text encoding')
}

function fail(line: number, message: string): never {
  throw new Error(`Protel2 line ${line}: ${message}`)
}

type Row = { readonly text: string; readonly line: number }

function componentFields(rows: readonly Row[], line: number): Protel2Component {
  function field(name: string, index: number): string {
    const label = rows[index]
    const value = rows[index + 1]
    if (label?.text !== name || value === undefined) fail(label?.line ?? line, `Expected ${name} and its value`)
    return value.text
  }
  const ref = field('DESIGNATOR', 0)
  if (ref.length === 0 || /\s/u.test(ref)) fail(line, 'Invalid component designator')
  return { ref, footprint: field('FOOTPRINT', 2), partType: field('PARTTYPE', 4), description: field('DESCRIPTION', 6), line }
}

function endpoint(row: Row, components: ReadonlyMap<string, Protel2Component>): Protel2Endpoint {
  const [id = ''] = row.text.split(/\s/u, 1)
  const details = row.text.slice(id.length).trimStart()
  let match: Protel2Endpoint | undefined
  for (let separator = id.indexOf('-'); separator >= 0; separator = id.indexOf('-', separator + 1)) {
    const ref = id.slice(0, separator)
    const pin = id.slice(separator + 1)
    if (pin === '' || !components.has(ref)) continue
    if (match !== undefined) fail(row.line, `Ambiguous endpoint ${id}`)
    match = { ref, pin, details, line: row.line }
  }
  return match ?? fail(row.line, `Unknown endpoint ${id}`)
}

/** Extracts exported records only. The file does not establish export scope or which missing pins are NC. */
export function parseAltiumProtel2(bytes: Uint8Array): Protel2Netlist {
  const { text, encoding } = decode(bytes)
  if (text.includes('\0')) throw new Error('Invalid Protel2 text: NUL byte')
  const lines = text.split(/\r\n|\n|\r/u)
  if (lines[0]?.trimEnd() !== header) fail(1, `Expected ${header}`)

  const components = new Map<string, Protel2Component>()
  const netBlocks: { readonly line: number; readonly rows: readonly Row[] }[] = []
  let cursor = 1
  while (cursor < lines.length) {
    const opening = lines[cursor]?.trim()
    const line = ++cursor
    if (opening === '') continue
    if (opening !== '[' && opening !== '(') fail(line, 'Expected a component or net block')
    const isComponent = opening === '['
    const closing = isComponent ? ']' : ')'
    const rows: Row[] = []
    while (cursor < lines.length && lines[cursor]?.trim() !== closing) {
      const value = lines[cursor]?.trim() ?? ''
      if (value === '[' || value === '(' || value === ']' || value === ')') break
      rows.push({ text: value, line: ++cursor })
    }
    if (lines[cursor]?.trim() !== closing) fail(line, `Unterminated ${isComponent ? 'component' : 'net'} block`)
    cursor++
    if (isComponent) {
      const record = componentFields(rows, line)
      if (components.has(record.ref)) fail(line, `Duplicate component ${record.ref}`)
      components.set(record.ref, record)
    } else {
      netBlocks.push({ line, rows })
    }
  }

  if (components.size === 0) fail(1, 'Expected at least one component')
  const seenPins = new Set<string>()
  const nets = netBlocks.map(({ line, rows: [name, ...rows] }) => {
    if (name === undefined || name.text === '') fail(line, 'Expected a net name')
    const endpoints = rows.filter(row => row.text !== '').map(row => {
      const record = endpoint(row, components)
      const key = `${record.ref}\0${record.pin}`
      if (seenPins.has(key)) fail(record.line, `Duplicate endpoint ${record.ref}-${record.pin}`)
      seenPins.add(key)
      return record
    })
    if (endpoints.length === 0) fail(line, 'Expected at least one net endpoint')
    return { name: name.text, line: name.line, endpoints }
  })
  return { format: 'protel2', encoding, components: [...components.values()], nets }
}
