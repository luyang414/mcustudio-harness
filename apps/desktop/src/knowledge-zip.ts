/**
 * 最小 ZIP 读取器：桌面导入知识库 ZIP 时只接受单卷、非加密的 store/deflate 条目。
 * 路径越界、链接、重复、超大条目和未知压缩方法都失败关闭。
 */
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'

const EOCD = 0x06054b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50
const MAX_ENTRIES = 10_000
const MAX_TOTAL_BYTES = 512 * 1024 * 1024
const MAX_FILE_BYTES = 256 * 1024 * 1024

function fail(message: string): never {
  throw new Error(`ZIP 无效：${message}`)
}

function u16(buffer: Buffer, offset: number): number {
  if (offset < 0 || offset + 2 > buffer.length) fail('条目越界')
  return buffer.readUInt16LE(offset)
}

function u32(buffer: Buffer, offset: number): number {
  if (offset < 0 || offset + 4 > buffer.length) fail('条目越界')
  return buffer.readUInt32LE(offset)
}

export function safeArchiveEntry(name: string): boolean {
  if (name === '' || name.length > 1024 || /[<>:"|?*\\]/u.test(name) || name.startsWith('/')) return false
  // oxlint-disable-next-line no-control-regex -- ZIP entry names must not contain terminal control characters.
  if (/[\u0000-\u001f\u007f]/u.test(name)) return false
  return name.split('/').every(part => part !== '' && !/[ .]$/u.test(part)
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part))
}

/** 解压到 destination，返回含指定清单文件的唯一根目录及 ZIP 摘要。 */
export function extractZipArchive(
  zipFile: string,
  destination: string,
  manifestNames: readonly string[],
): { readonly directory: string; readonly sha256: string } {
  if (!isAbsolute(zipFile) || !isAbsolute(destination)) fail('必须使用绝对路径')
  const source = lstatSync(zipFile)
  if (!source.isFile() || source.isSymbolicLink()) fail('必须使用普通 ZIP 文件')
  if (source.size > MAX_TOTAL_BYTES) fail('ZIP 文件超过大小上限')
  const zip = readFileSync(zipFile)
  if (zip.length > MAX_TOTAL_BYTES) fail('ZIP 文件超过大小上限')
  if (zip.length < 22) fail('文件过短')
  let eocd = -1
  for (let offset = zip.length - 22; offset >= Math.max(0, zip.length - 22 - 0xffff); offset -= 1) {
    if (u32(zip, offset) === EOCD) { eocd = offset; break }
  }
  if (eocd < 0) fail('找不到中央目录')
  const disk = u16(zip, eocd + 4)
  const centralDisk = u16(zip, eocd + 6)
  const count = u16(zip, eocd + 10)
  const centralSize = u32(zip, eocd + 12)
  const centralOffset = u32(zip, eocd + 16)
  if (disk !== 0 || centralDisk !== 0) fail('不支持分卷 ZIP')
  if (count === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) fail('不支持 ZIP64')
  if (count > MAX_ENTRIES) fail('条目数量超过上限')
  if (centralOffset + centralSize > zip.length) fail('中央目录越界')

  const root = resolve(destination)
  mkdirSync(root, { recursive: true })
  const seen = new Set<string>()
  let total = 0
  let offset = centralOffset
  for (let index = 0; index < count; index += 1) {
    if (u32(zip, offset) !== CENTRAL) fail('中央目录条目损坏')
    const flags = u16(zip, offset + 8)
    const method = u16(zip, offset + 10)
    const compressedSize = u32(zip, offset + 20)
    const uncompressedSize = u32(zip, offset + 24)
    const nameLength = u16(zip, offset + 28)
    const extraLength = u16(zip, offset + 30)
    const commentLength = u16(zip, offset + 32)
    const external = u32(zip, offset + 38)
    const localOffset = u32(zip, offset + 42)
    const nameEnd = offset + 46 + nameLength
    if (nameEnd > zip.length) fail('条目名越界')
    const name = zip.subarray(offset + 46, nameEnd).toString('utf8')
    offset = nameEnd + extraLength + commentLength
    if (offset > zip.length) fail('中央目录越界')
    const directoryEntry = name.endsWith('/')
    const path = directoryEntry ? name.slice(0, -1) : name
    if (!safeArchiveEntry(path)) fail(`不安全路径：${name}`)
    const key = path.toLowerCase()
    if (seen.has(key)) fail(`重复条目：${name}`)
    seen.add(key)
    if ((flags & 0x1) !== 0) fail(`加密条目不支持：${name}`)
    if ((flags & 0x800) === 0) {
      // The design artifact writes UTF-8 names; non-UTF-8 entries are not accepted.
      fail(`条目名未声明 UTF-8：${name}`)
    }
    if (((external >>> 16) & 0o170000) === 0o120000) fail(`链接条目不支持：${name}`)
    if (directoryEntry) {
      if (uncompressedSize !== 0) fail(`目录条目不得包含文件数据：${name}`)
      continue
    }
    if (uncompressedSize > MAX_FILE_BYTES) fail(`条目超过单文件上限：${name}`)
    if (method !== 0 && method !== 8) fail(`不支持的压缩方法：${name}`)
    total += uncompressedSize
    if (total > MAX_TOTAL_BYTES) fail('解压总量超过上限')

    const local = localOffset
    if (u32(zip, local) !== LOCAL) fail(`本地条目损坏：${name}`)
    const localNameLength = u16(zip, local + 26)
    const localExtraLength = u16(zip, local + 28)
    const dataStart = local + 30 + localNameLength + localExtraLength
    if (dataStart + compressedSize > zip.length) fail(`条目数据越界：${name}`)
    const compressed = zip.subarray(dataStart, dataStart + compressedSize)
    let bytes: Buffer
    if (method === 0) {
      bytes = Buffer.from(compressed)
    } else {
      try {
        bytes = inflateRawSync(compressed, { maxOutputLength: MAX_FILE_BYTES })
      } catch (error) {
        fail(`解压失败：${name}：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (bytes.length !== uncompressedSize) fail(`解压大小不符：${name}`)
    const target = resolve(root, ...name.split('/'))
    const tail = relative(root, target)
    if (tail.startsWith('..') || isAbsolute(tail)) fail(`路径越界：${name}`)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, bytes, { flag: 'wx' })
  }

  const digest = createHash('sha256').update(zip).digest('hex')
  if (manifestNames.some(name => existsSync(join(root, name)))) return { directory: root, sha256: digest }
  const directories = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory())
  const candidates = directories.filter(entry => manifestNames.some(name => existsSync(join(root, entry.name, name))))
  if (candidates.length !== 1) fail('ZIP 必须包含唯一的资源根目录')
  return { directory: join(root, candidates[0]!.name), sha256: digest }
}

/** 知识包 ZIP：根目录或唯一子目录含 manifest.json。 */
export function extractKnowledgeZip(zipFile: string, destination: string): { readonly directory: string; readonly sha256: string } {
  return extractZipArchive(zipFile, destination, ['manifest.json'])
}

/** 工程模板 ZIP：根目录或唯一子目录含 template.json/manifest.json。 */
export function extractTemplateZip(zipFile: string, destination: string): { readonly directory: string; readonly sha256: string } {
  return extractZipArchive(zipFile, destination, ['template.json', 'manifest.json'])
}
