/**
 * 本机字体族枚举（主进程）。浏览器无法无授权列出系统字体，因此这里直接扫描
 * 平台字体目录、读取 sfnt `name` 表得到字体族名。只做选择器需要的最小解析：
 * 读表目录定位 `name` 表，取 nameID 16（排版族名）优先、否则 1（族名）。
 * 定点读取而非整文件读入，避免 CJK 大字体集拖慢。
 */
import { open, readdir, type FileHandle } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 只接受常见 sfnt 容器扩展名。 */
const FONT_FILE = /\.(?:ttf|otf|ttc|otc)$/iu
/** `name` 表读取上限；真实表远小于此。 */
const MAX_NAME_TABLE = 512 * 1024
/** 结果上限，防止异常目录无限增长。 */
const MAX_FAMILIES = 2000
/** 每个集合最多读取的字面数。 */
const MAX_COLLECTION_FACES = 64

/** 平台字体目录（只读、来自环境变量与固定路径，不接受外部输入）。 */
function fontDirectories(): string[] {
  if (process.platform === 'win32') {
    const dirs: string[] = []
    if (process.env['WINDIR']) dirs.push(join(process.env['WINDIR'], 'Fonts'))
    if (process.env['LOCALAPPDATA']) dirs.push(join(process.env['LOCALAPPDATA'], 'Microsoft', 'Windows', 'Fonts'))
    return dirs
  }
  if (process.platform === 'darwin') {
    return ['/System/Library/Fonts', '/Library/Fonts', join(homedir(), 'Library', 'Fonts')]
  }
  return ['/usr/share/fonts', '/usr/local/share/fonts', join(homedir(), '.fonts'), join(homedir(), '.local', 'share', 'fonts')]
}

/** 去重（忽略大小写）并按名称排序，保留首次出现的写法。 */
export function dedupeFamilies(names: readonly string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of names) {
    const name = raw.trim()
    if (name === '') continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(name)
    if (out.length >= MAX_FAMILIES) break
  }
  return out.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
}

/** 定点读取 `length` 字节；短读时返回已读部分。 */
async function readAt(handle: FileHandle, position: number, length: number): Promise<Buffer> {
  const size = Math.max(0, Math.trunc(length))
  if (size === 0) return Buffer.alloc(0)
  const buffer = Buffer.alloc(size)
  let filled = 0
  while (filled < size) {
    const { bytesRead } = await handle.read(buffer, filled, size - filled, position + filled)
    if (bytesRead <= 0) break
    filled += bytesRead
  }
  return filled === size ? buffer : buffer.subarray(0, filled)
}

/** 从 `name` 表取族名：优先排版族名（16），回退族名（1）；按语言挑最优。 */
function familyFromNameTable(table: Buffer): string | undefined {
  if (table.length < 6) return undefined
  const count = table.readUInt16BE(2)
  const stringOffset = table.readUInt16BE(4)
  const chosen = new Map<number, { score: number; value: string }>()
  for (let i = 0; i < count; i += 1) {
    const at = 6 + i * 12
    if (at + 12 > table.length) break
    const platformID = table.readUInt16BE(at)
    const languageID = table.readUInt16BE(at + 4)
    const nameID = table.readUInt16BE(at + 6)
    if (nameID !== 1 && nameID !== 16) continue
    const length = table.readUInt16BE(at + 8)
    const offset = table.readUInt16BE(at + 10)
    const start = stringOffset + offset
    const end = Math.min(table.length, start + length)
    if (start >= table.length || end <= start) continue
    const slice = table.subarray(start, end)
    let value = ''
    if (platformID === 3 || platformID === 0) {
      for (let j = 0; j + 1 < slice.length; j += 2) value += String.fromCharCode(slice.readUInt16BE(j))
    } else if (platformID === 1) {
      value = slice.toString('latin1')
    }
    value = value.split('\u0000').join('').trim()
    if (value === '') continue
    const languageRank = platformID === 3 ? (languageID === 0x0409 ? 0 : languageID === 0x0804 ? 1 : 2) : platformID === 0 ? 3 : 4
    const score = (nameID === 16 ? 0 : 100) + languageRank
    const previous = chosen.get(nameID)
    if (previous === undefined || score < previous.score) chosen.set(nameID, { score, value })
  }
  return chosen.get(16)?.value ?? chosen.get(1)?.value
}

/** 读一个 sfnt 字面（偏移可能位于集合内）。 */
async function familiesFromFace(handle: FileHandle, faceOffset: number): Promise<string[]> {
  const header = await readAt(handle, faceOffset, 12)
  if (header.length < 12) return []
  const numTables = header.readUInt16BE(4)
  if (numTables === 0) return []
  const records = await readAt(handle, faceOffset + 12, numTables * 16)
  for (let i = 0; i + 16 <= records.length; i += 16) {
    if (records.toString('latin1', i, i + 4) !== 'name') continue
    const offset = records.readUInt32BE(i + 8)
    const length = records.readUInt32BE(i + 12)
    const table = await readAt(handle, offset, Math.min(length, MAX_NAME_TABLE))
    const family = familyFromNameTable(table)
    return family === undefined ? [] : [family]
  }
  return []
}

/** 读单个字体文件；集合字体逐个字面读取。 */
async function familiesFromFile(path: string): Promise<string[]> {
  const handle = await open(path, 'r')
  try {
    const tag = await readAt(handle, 0, 4)
    if (tag.length < 4) return []
    if (tag.toString('latin1', 0, 4) === 'ttcf') {
      const head = await readAt(handle, 0, 12)
      if (head.length < 12) return []
      const numFonts = Math.min(head.readUInt32BE(8), MAX_COLLECTION_FACES)
      const offsets = await readAt(handle, 12, numFonts * 4)
      const families: string[] = []
      for (let i = 0; i + 4 <= offsets.length; i += 4) {
        families.push(...await familiesFromFace(handle, offsets.readUInt32BE(i)))
      }
      return families
    }
    return await familiesFromFace(handle, 0)
  } finally {
    await handle.close()
  }
}

/** 列出目录下的字体文件（递归），失败返回空。 */
async function fontFiles(directory: string): Promise<string[]> {
  try {
    const names = await readdir(directory, { recursive: true })
    return names.filter(name => FONT_FILE.test(name)).map(name => join(directory, name))
  } catch {
    return []
  }
}

let cached: Promise<string[]> | undefined

/**
 * 枚举本机字体族（进程内缓存）。只读平台字体目录，输入不可控。
 * @returns 去重排序后的字体族名列表。
 */
export function listInstalledFontFamilies(): Promise<string[]> {
  cached ??= (async () => {
    const groups = await Promise.all(fontDirectories().map(fontFiles))
    const families: string[] = []
    for (const file of groups.flat()) {
      try {
        families.push(...await familiesFromFile(file))
      } catch {
        // 单个损坏或不支持的字体跳过，不阻断整体枚举。
      }
    }
    return dedupeFamilies(families)
  })()
  return cached
}
