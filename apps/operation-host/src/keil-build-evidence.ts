import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import { verifyManagedPath } from './config-snapshot.js'
import type { DependencyCoverage } from './dependency-scan.js'
import { validateIntelHex } from './hex.js'
import type { InputSnapshot } from './input-snapshot.js'

const MAX_FILE_BYTES = 16 * 1024 * 1024
const MAX_OBJECTS = 512
const CPP_SOURCE = /\.(?:c|cc|cpp|cxx|s|asm)$/iu
const PATH_BAD = /["<>|?*\p{Cc}]/u

function pathKey(path: string): string {
  return resolve(path).toLowerCase()
}

function nativePath(cwd: string, path: string): string {
  const clean = path.replace(/^"(.*)"$/u, '$1')
  if (clean === '' || PATH_BAD.test(clean) || /^[/\\]/u.test(clean)
    || /:/u.test(clean.replace(/^[A-Za-z]:[/\\]/u, ''))
    || clean.split(/[\\/]/u).some(segment => segment !== '.' && segment !== '..' && /[. ]$/u.test(segment))) {
    throw new Error('unsupported path in Keil evidence')
  }
  return resolve(cwd, clean)
}

interface KeilEvidenceInput {
  projectRoot: string
  outputDirectory: string
  outputName: string
  cwd: string
  target: string
  executable: string
  snapshot: InputSnapshot
  previous: ReadonlySet<string>
  buildStartedAt: string
  log: string
}

export function readKeilOutputBaseline(projectRoot: string, outputDirectory: string): ReadonlySet<string> {
  verifyManagedPath(projectRoot, outputDirectory, 'directory')
  const entries = readdirSync(outputDirectory, { withFileTypes: true })
  if (entries.length > 25_000 || entries.some(entry => entry.isSymbolicLink())) {
    throw new Error('unsafe Keil output baseline')
  }
  return new Set(entries.map(entry => entry.name.toLowerCase()))
}

function readStableFile(path: string): Buffer {
  const before = lstatSync(path, { bigint: true })
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(MAX_FILE_BYTES)) throw new Error('invalid Keil evidence file')
  const bytes = readFileSync(path)
  const after = lstatSync(path, { bigint: true })
  if (before.dev !== after.dev || before.ino !== after.ino || before.size !== BigInt(bytes.length)
    || before.size !== after.size || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs
    || !after.isFile() || after.nlink !== 1n) throw new Error('Keil evidence changed while reading')
  return bytes
}

function readFreshOutput(input: KeilEvidenceInput, path: string): Buffer {
  if (pathKey(dirname(path)) !== pathKey(input.outputDirectory)
    || input.previous.has(basename(path).toLowerCase())) throw new Error('Keil evidence requires fresh output paths')
  // UV4 lowercases object paths in its response and dependency files.
  const real = realpathSync.native(path)
  if (pathKey(real) !== pathKey(path)) throw new Error('linked Keil evidence file')
  verifyManagedPath(input.projectRoot, real, 'file')
  if (lstatSync(real).mtimeMs < Date.parse(input.buildStartedAt) - 2_000) throw new Error('stale Keil evidence')
  return readStableFile(real)
}

function readLinkResponse(input: KeilEvidenceInput, text: string) {
  const tokens: string[] = text.match(/"[^"\r\n]*"|[^\s"]+/gu) ?? []
  if (tokens.join(' ') !== text.trim().replace(/"[^"\r\n]*"|\s+/gu, token => token.startsWith('"') ? token : ' ')) {
    throw new Error('malformed Keil link response')
  }
  const objects = new Map<string, string>()
  const libraries: string[] = []
  const paths = new Map<string, string>()
  const switches = new Set(['--strict', '--summary_stderr', '--map', '--load_addr_map_info', '--xref',
    '--callgraph', '--symbols', '--library_type=microlib', '--library_type=standardlib'])
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (switches.has(token)) continue
    if (token === '--cpu' || token === '--info') {
      if (!/^[A-Za-z0-9+_-]+$/u.test(tokens[++i] ?? '')) throw new Error('unsupported Keil linker option')
      continue
    }
    if (token === '--scatter' || token === '--list' || token === '-o') {
      if (paths.has(token) || tokens[i + 1] === undefined) throw new Error('ambiguous Keil linker output')
      paths.set(token, nativePath(input.cwd, tokens[++i]!))
      continue
    }
    if (token.startsWith('-') || token.startsWith('@')) throw new Error('unsupported Keil linker option')
    const path = nativePath(input.cwd, token)
    const suffix = extname(path).toLowerCase()
    if (suffix === '.o') {
      const key = pathKey(path)
      if (objects.has(key) || objects.size >= MAX_OBJECTS) throw new Error('invalid Keil link object list')
      objects.set(key, path)
    } else if (suffix === '.a' || suffix === '.l' || suffix === '.lib') {
      libraries.push(path)
    } else {
      throw new Error('unsupported Keil linker input')
    }
  }
  const scatter = paths.get('--scatter')
  const axf = paths.get('-o')
  const map = paths.get('--list')
  if (scatter === undefined || axf === undefined || map === undefined || objects.size === 0 || !tokens.includes('--map')) {
    throw new Error('incomplete Keil link response')
  }
  return { objects: [...objects.values()], libraries, scatter, axf, map }
}

function compileLog(input: KeilEvidenceInput, axf: string): Set<string> {
  const lines = input.log.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
  const compiler = /^\*\*\* Using Compiler 'V5\.\d+(?: update \d+)? \(build \d+\)', folder: '([^']+)'$/u.exec(lines[0] ?? '')
  const expectedBin = resolve(dirname(input.executable), '..', 'ARM', 'ARMCC', 'Bin')
  const link = lines.indexOf('linking...')
  const hex = lines.indexOf('FromELF: creating hex file...')
  const summary = /^"([^"]+)" - 0 Error\(s\), \d+ Warning\(s\)\.$/u.exec(lines[hex + 1] ?? '')
  if (compiler?.[1] === undefined || pathKey(nativePath(input.cwd, compiler[1])) !== pathKey(expectedBin)
    || lines[1] !== "Build target '" + input.target + "'" || link < 3 || hex !== link + 2
    || !/^Program Size: Code=\d+ RO-data=\d+ RW-data=\d+ ZI-data=\d+$/u.test(lines[link + 1] ?? '')
    || summary?.[1] === undefined || pathKey(nativePath(input.cwd, summary[1])) !== pathKey(axf)
    || !/^Build Time Elapsed:\s+\d+:\d+:\d+$/u.test(lines[hex + 2] ?? '') || lines.length !== hex + 3) {
    throw new Error('Keil log does not prove the selected AC5 target and FromELF run')
  }
  const sources = new Set<string>()
  for (const line of lines.slice(2, link)) {
    const source = /^(?:compiling|assembling) ([^/\\]+)\.\.\.$/u.exec(line)?.[1]
    if (source !== undefined && CPP_SOURCE.test(source)) {
      const key = source.toLowerCase()
      if (sources.has(key)) throw new Error('ambiguous Keil compilation log')
      sources.add(key)
    } else if (!/^(?:.+: )?warning:/iu.test(line)) {
      throw new Error('unsupported Keil compilation log')
    }
  }
  return sources
}

function verifyScatterScript(text: string): void {
  // The supported AC5 scatter subset consists of numeric regions and selectors only.
  const script = text.replace(/;[^\r\n]*/gu, '')
  const tokens = script.match(/[A-Za-z_.*$][\w.*$]*|\+?[A-Z]+|0x[\da-f]+|\d+|[{}(),]/giu) ?? []
  if (tokens.join('') !== script.replace(/\s/gu, '') || !script.includes('{') || !script.includes('}')
    || /\b(?:include|incbin|input|group|import)\b/iu.test(script)) throw new Error('unsupported Keil scatter script')
}

function runtimeLibraries(text: string): string[] {
  if (!/^Component: ARM Compiler 5\.\d+.* Tool: armlink \[[\da-f]+\]\r?$/imu.test(text)
    || !/^Image component sizes\r?$/mu.test(text)) throw new Error('unsupported Keil linker map')
  const table = /^\s+Code \(inc\. data\).* Debug\s+Library Name\r?\n([\s\S]*?)^\s+---+/mu.exec(text)?.[1]
  if (table === undefined) throw new Error('missing Keil runtime library table')
  return table.trim().split(/\r?\n/u).map(line => {
    const name = /^\s*(?:\d+\s+){6}([A-Za-z0-9_.-]+\.(?:l|a|lib))\s*$/iu.exec(line)?.[1]
    if (name === undefined) throw new Error('unsupported Keil library map entry')
    return name
  })
}

function verifyConvertedHex(axf: Buffer, hex: Buffer): void {
  if (axf.length < 52 || !axf.subarray(0, 7).equals(Buffer.from([127, 69, 76, 70, 1, 1, 1]))
    || axf.readUInt16LE(16) !== 2 || axf.readUInt16LE(18) !== 40 || axf.readUInt16LE(42) !== 32) {
    throw new Error('unsupported Keil AXF image')
  }
  const table = axf.readUInt32LE(28)
  const count = axf.readUInt16LE(44)
  if (count === 0 || count > 128 || table < 52 || table + count * 32 > axf.length) throw new Error('invalid AXF program headers')
  const segments: { address: number; bytes: Buffer }[] = []
  for (let i = table; i < table + count * 32; i += 32) {
    if (axf.readUInt32LE(i) !== 1) continue
    const offset = axf.readUInt32LE(i + 4)
    const address = axf.readUInt32LE(i + 12)
    const size = axf.readUInt32LE(i + 16)
    if (size > axf.readUInt32LE(i + 20) || offset + size > axf.length || address + size > 0x1_0000_0000) {
      throw new Error('invalid AXF load range')
    }
    if (size !== 0) segments.push({ address, bytes: axf.subarray(offset, offset + size) })
  }
  segments.sort((a, b) => a.address - b.address)
  const hexText = hex.toString('ascii')
  if (!validateIntelHex(hexText).valid) throw new Error('invalid Keil Intel HEX')
  let upper = 0
  let segmentIndex = 0
  let segmentOffset = 0
  let sawEntry = false
  for (const line of hexText.trim().split(/\r?\n/u)) {
    const record = Buffer.from(line.trim().slice(1), 'hex')
    const offset = record.readUInt16BE(1)
    const size = record[0]
    const kind = record[3]
    if (kind === 4 && offset === 0 && size === 2) upper = record.readUInt16BE(4) * 65536
    else if (kind === 5 && offset === 0 && size === 4 && !sawEntry && record.readUInt32BE(4) === axf.readUInt32LE(24)) sawEntry = true
    else if (kind === 1 && offset === 0 && size === 0) break
    else if (kind === 0 && size !== undefined && size > 0 && offset + size <= 65536) {
      const segment = segments[segmentIndex]
      if (segment === undefined || upper + offset !== segment.address + segmentOffset
        || segmentOffset + size > segment.bytes.length
        || !record.subarray(4, 4 + size).equals(segment.bytes.subarray(segmentOffset, segmentOffset + size))) {
        throw new Error('Keil HEX does not match the linked AXF image')
      }
      segmentOffset += size
      if (segmentOffset === segment.bytes.length) {
        segmentIndex++
        segmentOffset = 0
      }
    } else throw new Error('unsupported Keil Intel HEX record')
  }
  if (segments.length === 0 || segmentIndex !== segments.length) throw new Error('incomplete Keil HEX image')
}

export function verifyKeilBuildEvidence(input: KeilEvidenceInput): {
  coverage: DependencyCoverage; linker: string; hexPath: string; hexSha256: string
} {
  const prefix = join(input.outputDirectory, input.outputName)
  const link = readLinkResponse(input, readFreshOutput(input, prefix + '.lnp').toString('utf8'))
  if (pathKey(link.axf) !== pathKey(prefix + '.axf') || pathKey(link.map) !== pathKey(prefix + '.map')) {
    throw new Error('Keil link output does not match the approved output name')
  }
  const compiled = compileLog(input, link.axf)
  const covered = new Map(input.snapshot.files.map(file => [pathKey(resolve(input.projectRoot, file.relativePath)), file]))
  const dependencies = new Set<string>()
  const requireCovered = (path: string): string => {
    const file = covered.get(pathKey(path))
    if (file === undefined) throw new Error('Keil input absent from the monitored snapshot')
    const real = realpathSync.native(path)
    if (pathKey(real) !== pathKey(path)) throw new Error('linked Keil dependency')
    const root = input.snapshot.roots.find(candidate => {
      const fromRoot = relative(candidate, real)
      return fromRoot !== '' && !fromRoot.startsWith('..') && !isAbsolute(fromRoot)
    })
    if (root === undefined) throw new Error('Keil input outside monitored roots')
    verifyManagedPath(root, real, 'file')
    if (createHash('sha256').update(readStableFile(real)).digest('hex') !== file.sha256) throw new Error('Keil dependency changed')
    dependencies.add(pathKey(path))
    return real
  }
  for (const path of link.libraries) requireCovered(path)
  const runtimeRoot = resolve(dirname(input.executable), '..', 'ARM', 'ARMCC', 'lib')
  const map = readFreshOutput(input, link.map).toString('utf8')
  for (const name of runtimeLibraries(map)) {
    const candidates = [...link.libraries.filter(path => basename(path).toLowerCase() === name.toLowerCase()),
      join(runtimeRoot, 'armlib', name), join(runtimeRoot, 'cpplib', name)]
      .filter(path => lstatSync(path, { throwIfNoEntry: false }) !== undefined)
    if (candidates.length !== 1 || candidates[0] === undefined) throw new Error('ambiguous Keil runtime library')
    requireCovered(candidates[0])
  }
  const scatter = pathKey(dirname(link.scatter)) === pathKey(input.outputDirectory)
    ? readFreshOutput(input, link.scatter) : readStableFile(requireCovered(link.scatter))
  verifyScatterScript(scatter.toString('utf8'))
  for (const path of link.objects) {
    readFreshOutput(input, path)
    const dep = path.slice(0, -2) + '.d'
    const rows = readFreshOutput(input, dep).toString('utf8').trim().split(/\r?\n/u)
    for (const [index, row] of rows.entries()) {
      const match = /^(.*?)\s*:\s+(.+)$/u.exec(row)
      if (match?.[1] === undefined || match[2] === undefined || pathKey(nativePath(input.cwd, match[1])) !== pathKey(path)) {
        throw new Error('Keil dependency record does not match the linked object')
      }
      const source = requireCovered(nativePath(input.cwd, match[2].trim()))
      if (index === 0 && !compiled.delete(basename(source).toLowerCase())) throw new Error('missing Keil compilation for linked object')
    }
  }
  if (compiled.size !== 0) throw new Error('Keil compilation and linker objects differ')
  const hexPath = prefix + '.hex'
  const hex = readFreshOutput(input, hexPath)
  verifyConvertedHex(readFreshOutput(input, link.axf), hex)
  return {
    coverage: { files: link.objects.length, dependencies: dependencies.size, uncovered: [], gap: null },
    linker: link.scatter, hexPath, hexSha256: createHash('sha256').update(hex).digest('hex'),
  }
}
