/**
 * USART1 源码识别：只读取工程内的 C/H 源文件，返回可在 UI 核对的 path:line。
 *
 * 这是 T4 的只读证据，不执行编译、不推断寄存器值；识别不到时返回
 * `not-detected`，由页面显示“尚未识别占用”，不猜测。
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { HardwareSourceEvidence, HardwareSourceEvidenceMatch } from './hardware-views-contract.js'

interface SourceLineMatch {
  readonly line: number
  readonly text: string
}

const MAX_SCAN_DEPTH = 8
const MAX_FILES = 600
const MAX_FILE_BYTES = 4 * 1024 * 1024
const SKIP_DIRECTORIES = new Set([
  '.git', '.agents', '.mcu-desktop', '.vs', '.cache', 'node_modules', 'Output', 'output',
  'build', 'dist', 'RTE', 'DebugConfig', 'MDK-ARM', 'EWARM', 'EIDE', 'Drivers', 'Packs',
])
const SOURCE_EXTENSION = /\.(?:c|h|cpp|hpp)$/iu

function readSmallFile(path: string): string | undefined {
  try {
    const stats = statSync(path)
    if (!stats.isFile() || stats.size > MAX_FILE_BYTES) return undefined
    return readFileSync(path, 'utf8')
  } catch {
    return undefined
  }
}

function collectSources(root: string): string[] {
  const files: string[] = []
  const walk = (directory: string, depth: number): void => {
    if (depth > MAX_SCAN_DEPTH || files.length >= MAX_FILES) return
    let entries
    try {
      entries = readdirSync(directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (files.length >= MAX_FILES) return
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        if (!SKIP_DIRECTORIES.has(entry.name)) walk(path, depth + 1)
      } else if (entry.isFile() && SOURCE_EXTENSION.test(entry.name)) {
        files.push(path)
      }
    }
  }
  walk(root, 0)
  return files
}

/** 注释和字符串中的文本不是源码占用证据；保留换行以维持行号。 */
function codeOnly(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//gu, value => value.replace(/[^\r\n]/gu, ' '))
    .replace(/\/\/[^\r\n]*/gu, value => value.replace(/[^\r\n]/gu, ' '))
    .replace(/"(?:\\.|[^"\\])*"/gu, value => `"${' '.repeat(Math.max(0, value.length - 2))}"`)
}

function lineMatches(text: string, pattern: RegExp): SourceLineMatch[] {
  const matches: SourceLineMatch[] = []
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (!pattern.test(line)) continue
    const snippet = line.trim().replace(/\s+/gu, ' ')
    matches.push({ line: index + 1, text: snippet.slice(0, 240) })
  }
  return matches
}

/** 纯读取识别结果；文件不可读时给出 unavailable，而不是把工程误判为未占用。 */
const INSTANCE_ASSIGN = /\b([A-Za-z_]\w*)\s*\.\s*Instance\s*=\s*USART1\b/u
const MSP_INSTANCE = /\b([A-Za-z_]\w*)\s*->\s*Instance\s*==\s*USART1\b/u
const HANDLE_BAUD = /\b([A-Za-z_]\w*)\s*\.\s*Init\.BaudRate\s*=\s*(\d+)/gu

/** 只取 `if (huart->Instance == USART1) { ... }` 的配置块，避免独立 GPIO 例程混入。 */
function usart1MspBlock(source: string): string | undefined {
  const match = MSP_INSTANCE.exec(source)
  if (match === null || match.index === undefined) return undefined
  const open = source.indexOf('{', match.index)
  if (open < 0) return undefined
  let depth = 1
  for (let index = open + 1; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1
    else if (source[index] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open + 1, index)
    }
  }
  return undefined
}

export function scanUsart1Source(projectRoot: string): HardwareSourceEvidence {
  if (!existsSync(projectRoot)) {
    return { status: 'unavailable', instance: 'USART1', files: [], matches: [], problem: '工程目录不存在' }
  }
  const files: string[] = []
  const matches: HardwareSourceEvidenceMatch[] = []
  let baudRate: number | undefined
  let txPin: string | undefined
  let rxPin: string | undefined
  let buildTarget: string | undefined
  try {
    const config = JSON.parse(readFileSync(join(projectRoot, 'mcustudio.json'), 'utf8')) as Record<string, unknown>
    if (typeof config['buildTarget'] === 'string' && config['buildTarget'].trim() !== '') buildTarget = config['buildTarget'].trim()
  } catch {
    // Optional project metadata; source detection is still useful without it.
  }
  let sawUsart = false
  let sawPin = false
  for (const file of collectSources(projectRoot)) {
    const text = readSmallFile(file)
    if (text === undefined) continue
    const source = codeOnly(text)
    const relativePath = relative(projectRoot, file).replaceAll('\\', '/')
    const instance = INSTANCE_ASSIGN.exec(source)?.[1]
    const mspBlock = usart1MspBlock(source)
    if (instance === undefined && mspBlock === undefined) continue
    const baudMatches = [...source.matchAll(HANDLE_BAUD)]
    const baud = baudMatches.find(item => item[1] === instance)
    const filePin = mspBlock !== undefined && /\bGPIO_AF1_USART1\b/u.test(mspBlock)
      && /\b(?:PA9|PA10|GPIO_PIN_9|GPIO_PIN_10)\b/u.test(mspBlock)
    const usartLines = lineMatches(source, /\bUSART1\b/u)
    const pinLines = filePin ? lineMatches(mspBlock, /\b(?:PA9|PA10|GPIO_PIN_9|GPIO_PIN_10)\b/u) : []
    const afLines = filePin ? lineMatches(mspBlock, /\bGPIO_AF1_USART1\b/u) : []
    const baudLines = baud === undefined ? [] : lineMatches(source, new RegExp(`\\b${baud[1]}\\s*\\.\\s*Init\\.BaudRate\\s*=\\s*\\d+`, 'u'))
    const fileMatches = [...new Map([...usartLines, ...pinLines, ...afLines, ...baudLines].map(match => [`${match.line}\0${match.text}`, match])).values()]
      .sort((left, right) => left.line - right.line)
    if (fileMatches.length === 0) continue
    files.push(relativePath)
    matches.push(...fileMatches.map(match => ({ ...match, path: relativePath })))
    sawUsart ||= instance !== undefined || mspBlock !== undefined
    sawPin ||= filePin
    if (baud !== undefined) {
      const value = Number(baud[2])
      if (Number.isSafeInteger(value) && value > 0) baudRate ??= value
    }
    if (filePin && txPin === undefined && /\b(?:PA9|GPIO_PIN_9)\b/u.test(mspBlock)) txPin = 'PA9'
    if (filePin && rxPin === undefined && /\b(?:PA10|GPIO_PIN_10)\b/u.test(mspBlock)) rxPin = 'PA10'
  }
  if (files.length === 0) {
    return {
      status: 'not-detected', instance: 'USART1', files: [], matches: [],
      ...(buildTarget === undefined ? {} : { buildTarget }),
    }
  }
  if (!sawUsart || !sawPin) {
    return {
      status: 'not-detected', instance: 'USART1', files, matches,
      ...(buildTarget === undefined ? {} : { buildTarget }),
    }
  }
  return {
    status: 'detected',
    instance: 'USART1',
    files,
    matches,
    ...(baudRate === undefined ? {} : { baudRate }),
    ...(txPin === undefined ? {} : { txPin }),
    ...(rxPin === undefined ? {} : { rxPin }),
    ...(buildTarget === undefined ? {} : { buildTarget }),
  }
}
