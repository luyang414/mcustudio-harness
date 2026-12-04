import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, extname, win32 } from 'node:path'
import { parseAltiumProtel2 } from './altium-protel2.js'
import { boardDigest, BOARD_REPORT_LIMIT, BOARD_SOURCE_LIMIT } from './snapshot.js'

async function readSource(path: string, extension: string, maxBytes: number) {
  if (extname(path).toLowerCase() !== extension) throw new Error(`需要 ${extension.toUpperCase()} 文件。`)
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    const before = await handle.stat()
    if (!before.isFile() || before.size === 0 || before.size > maxBytes) throw new Error('文件为空、过大或不可作为普通文件读取。')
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
      throw new Error('文件在读取时已变更，请重试。')
    }
    const bytes = buffer.subarray(0, bytesRead)
    return { bytes, fileName: basename(path), sha256: boardDigest(bytes) }
  } finally {
    await handle.close()
  }
}

export async function loadBoardNetlist(path: string) {
  const { bytes, fileName, sha256 } = await readSource(path, '.net', BOARD_SOURCE_LIMIT)
  return { bytes, fileName, sha256, netlist: parseAltiumProtel2(bytes) }
}

export async function loadBoardReport(path: string, netlistName: string) {
  const src = await readSource(path, '.txt', BOARD_REPORT_LIMIT)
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
