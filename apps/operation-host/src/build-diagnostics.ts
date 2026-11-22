import { stripVTControlCharacters } from 'node:util'

export interface BuildDiagnostics {
  phase: 'configure' | 'build'
  errors?: number
  warnings?: number
  flashBytes?: number
  ramBytes?: number
  first?: { severity: 'error' | 'warning'; message: string }
}

function keilDiagnostic(line: string): 'error' | 'warning' | undefined {
  const severity = /\b(error|warning):\s+(?:[#A-Z]\d|\S)/iu.exec(line)?.[1]?.toLowerCase()
  if (severity === 'error' || severity === 'warning') return severity
  return undefined
}

function makeDiagnostic(line: string): 'error' | 'warning' | undefined {
  if (/\b(?:fatal )?error:|\bundefined reference to\b/iu.test(line)) return 'error'
  if (/\bwarning:/iu.test(line)) return 'warning'
  if (/^make(?:\[\d+\])?:\s+\*\*\*/u.test(line)) return 'error'
  return undefined
}

/** Read complete log lines while keeping the raw output in the operation archive. */
export class BuildDiagnosticReader {
  private tail = ''
  private overflow = false
  private first: BuildDiagnostics['first']
  private fallbackFailure: BuildDiagnostics['first']
  private counts: Pick<BuildDiagnostics, 'errors' | 'warnings'> | undefined
  private programSize: Pick<BuildDiagnostics, 'flashBytes' | 'ramBytes'> | undefined
  private cmakeContinuation: BuildDiagnostics['first']

  constructor(
    private readonly backend: boolean | 'cmake-gcc' | 'iar-ewarm',
    private readonly phase: BuildDiagnostics['phase'] = 'build',
  ) {}

  append(chunk: string): void {
    const lines = chunk.split(/\r?\n/u)
    const start = lines.shift() ?? ''
    const limit = 8192
    const line = (this.tail + start).slice(0, limit)
    if (lines.length === 0) {
      this.overflow ||= this.tail.length + start.length > limit
      this.tail = line
      return
    }
    if (!this.overflow && this.tail.length + start.length <= limit) this.readLine(line)
    this.overflow = false
    this.tail = lines.pop() ?? ''
    if (this.tail.length > limit) {
      this.overflow = true
      this.tail = ''
    }
    for (const complete of lines) {
      if (complete.length <= limit) this.readLine(complete)
    }
  }

  finish(): BuildDiagnostics | undefined {
    if (!this.overflow && this.tail !== '') this.readLine(this.tail)
    const first = this.first?.severity === 'error' ? this.first : this.fallbackFailure ?? this.first
    if (first === undefined && this.counts === undefined && this.programSize === undefined) return undefined
    return { phase: this.phase, ...this.counts, ...this.programSize, ...(first === undefined ? {} : { first }) }
  }

  private readLine(raw: string): void {
    const plain = stripVTControlCharacters(raw)
    const line = plain.trim()
    if (this.cmakeContinuation !== undefined) {
      if (/^\s+\S/u.test(plain)) {
        this.cmakeContinuation.message = `${this.cmakeContinuation.message} ${line}`.slice(0, 512)
        return
      }
      this.cmakeContinuation = undefined
    }
    if (this.backend === true) {
      // Ported from embeddedskills keil_build.py parse_log. See THIRD_PARTY_NOTICES.md.
      const counts = /\b(?<errors>[0-9]+)\s+Error\(s\)\s*,\s*(?<warnings>[0-9]+)\s+Warning\(s\)/u.exec(line)?.groups
      if (counts !== undefined) {
        const errors = Number(counts['errors'])
        const warnings = Number(counts['warnings'])
        if (Number.isSafeInteger(errors) && Number.isSafeInteger(warnings)) this.counts = { errors, warnings }
      }
      const size = /\bProgram Size:\s+Code=(\d+)\s+RO-data=(\d+)\s+RW-data=(\d+)\s+ZI-data=(\d+)\b/u.exec(line)
      if (size !== null) {
        const rwData = Number(size[3])
        const flashBytes = Number(size[1]) + Number(size[2]) + rwData
        const ramBytes = rwData + Number(size[4])
        if (Number.isSafeInteger(flashBytes) && Number.isSafeInteger(ramBytes)) this.programSize = { flashBytes, ramBytes }
      }
    }
    if (this.backend === 'iar-ewarm') {
      const total = /^Total number of (errors|warnings):\s*(\d+)$/u.exec(line)
      const kind = total?.[1]
      const count = Number(total?.[2])
      if ((kind === 'errors' || kind === 'warnings') && Number.isSafeInteger(count)) {
        this.counts = { ...this.counts, [kind]: count }
        return
      }
      if (line === 'Build failed') {
        this.fallbackFailure ??= { severity: 'error', message: line }
        return
      }
    }
    const cmake = this.backend === 'cmake-gcc' ? /^CMake (Error|Warning)(?:\s|:)/u.exec(line)?.[1] : undefined
    const iar = this.backend === 'iar-ewarm' ? /\b(Error|Warning)\[[\w]+\]:/u.exec(line)?.[1] : undefined
    const severity = cmake === 'Error' || iar === 'Error' ? 'error'
      : cmake === 'Warning' || iar === 'Warning' ? 'warning'
        : this.backend === true ? keilDiagnostic(line) : makeDiagnostic(line)
    if (severity === undefined) return
    const diagnostic = { severity, message: line.slice(0, 512) }
    if (this.backend !== true && /^make(?:\[\d+\])?:\s+\*\*\*/u.test(line)) {
      this.fallbackFailure ??= diagnostic
    } else if (this.first === undefined || (this.first.severity === 'warning' && severity === 'error')) {
      this.first = diagnostic
      if (cmake !== undefined) this.cmakeContinuation = diagnostic
    }
  }
}
