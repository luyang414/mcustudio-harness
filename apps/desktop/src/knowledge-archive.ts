import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { createRequire } from 'node:module'
import type { FileSystem, SevenZipModuleFactory } from '7z-wasm'
import { extractZipArchive, safeArchiveEntry } from './knowledge-zip.js'

export type StudioArchiveFormat = 'zip' | '7z'

const createSevenZip = createRequire(import.meta.url)('7z-wasm') as SevenZipModuleFactory

const SEVEN_ZIP_SIGNATURE = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c])
const MAX_ENTRIES = 10_000
const MAX_TOTAL_BYTES = 512 * 1024 * 1024
const MAX_FILE_BYTES = 256 * 1024 * 1024
const MAX_LIST_LINES = MAX_ENTRIES * 20

function fail(message: string): never {
  throw new Error(`7z 无效：${message}`)
}

/** Parse the technical listing before decoding or copying archive data. */
function listedEntries(lines: readonly string[]): Map<string, number | null> {
  const entries = new Map<string, number | null>()
  const names = new Set<string>()
  let total = 0
  for (const record of lines.join('\n').trimEnd().split(/\n{2,}/u)) {
    const fields = new Map<string, string>()
    for (const line of record.split('\n')) {
      const separator = line.indexOf(' = ')
      const key = line.slice(0, separator)
      if (separator <= 0 || fields.has(key)) fail('条目清单损坏')
      fields.set(key, line.slice(separator + 3))
    }
    const name = fields.get('Path')?.replaceAll('\\', '/')
    const rawSize = fields.get('Size')
    const attributes = fields.get('Attributes') ?? ''
    const flags = attributes.split(' ')[0] ?? ''
    const directory = fields.get('Folder') === '+' || flags.includes('D')
    if (name === undefined || !safeArchiveEntry(name) || rawSize === undefined || !/^\d+$/u.test(rawSize)) {
      fail('条目路径或大小无效')
    }
    if (fields.get('Encrypted') !== '-' || /(?:^|\s)l[rwx-]{9}/u.test(attributes)
      || flags.includes('L')
      || ['Symbolic Link', 'Hard Link', 'Alternate Stream', 'Anti'].some(key =>
        fields.has(key) && fields.get(key) !== '-' && fields.get(key) !== '')) fail('不支持加密、链接或特殊条目')
    const size = Number(rawSize)
    const folded = name.toLowerCase()
    if (names.has(folded)) fail('重复条目')
    if (size > MAX_FILE_BYTES || (directory && size !== 0)) fail('单条目超过大小上限')
    total += size
    if (total > MAX_TOTAL_BYTES || entries.size >= MAX_ENTRIES) fail('解包总大小或条目数超过上限')
    names.add(folded)
    entries.set(name, directory ? null : size)
  }
  return entries
}

function archiveFiles(fs: FileSystem, entries: ReadonlyMap<string, number | null>): readonly string[] {
  const directories = new Set<string>()
  const files: string[] = []
  for (const [path, size] of entries) {
    const names = path.split('/')
    for (let length = 1; length < names.length; length += 1) directories.add(names.slice(0, length).join('/'))
    if (size === null) directories.add(path)
    else files.push(path)
  }
  const seen = new Set<string>()
  const visit = (base: string) => {
    for (const name of fs.readdir('/output/' + base)) {
      if (name === '.' || name === '..') continue
      const path = base + name
      const full = '/output/' + path
      const stat = fs.lstat(full)
      if (fs.isDir(stat.mode) && directories.has(path)) {
        visit(path + '/')
      } else if (fs.isFile(stat.mode) && entries.get(path) === stat.size) {
        seen.add(path)
      } else {
        fail('解包结果与清单不符')
      }
    }
  }
  visit('')
  if (seen.size !== files.length) fail('解包缺少条目')
  return files
}

/** 7z 解包只访问 WASM 内存文件系统，通过校验后才复制普通文件。 */
async function extractSevenZipArchive(
  file: string,
  destination: string,
  manifestNames: readonly string[],
): Promise<{ readonly directory: string; readonly sha256: string }> {
  if (!isAbsolute(file) || !isAbsolute(destination)) fail('必须使用绝对路径')
  const source = await lstat(file)
  if (!source.isFile() || source.size > MAX_TOTAL_BYTES) fail('必须使用大小合规的普通文件')
  const bytes = await readFile(file)
  if (bytes.length !== source.size || !bytes.subarray(0, SEVEN_ZIP_SIGNATURE.length).equals(SEVEN_ZIP_SIGNATURE)) fail('归档格式或大小无效')

  const listing: string[] = []
  let collecting = true
  const archive = await createSevenZip({
    print(line) {
      if (!collecting) return
      if (listing.length >= MAX_LIST_LINES) fail('条目清单超过上限')
      listing.push(line)
    },
    printErr() { /* Decoder errors are reported by the exit code. */ },
    quit(code, error) { if (code !== 0) throw error },
  })
  archive.FS.writeFile('/resource.7z', bytes)
  try {
    archive.callMain(['l', '-slt', '-ba', '-bsp0', '-t7z', '-p-', '/resource.7z'])
  } catch { fail('无法读取归档清单') }
  const entries = listedEntries(listing)
  collecting = false
  try {
    archive.callMain(['x', '-y', '-bsp0', '-t7z', '-p-', '-o/output', '/resource.7z'])
  } catch { fail('解包失败') }
  const files = archiveFiles(archive.FS, entries)
  const roots = new Set<string>()
  for (const path of files) {
    const parts = path.split('/')
    if (manifestNames.includes(parts.at(-1)!) && parts.length <= 2) roots.add(parts.length === 1 ? '' : parts[0]!)
  }
  const root = roots.has('') ? '' : roots.size === 1 ? [...roots][0]! : fail('必须包含唯一的资源根目录')
  await mkdir(destination)
  for (const path of files) {
    const target = join(destination, ...path.split('/'))
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, archive.FS.readFile('/output/' + path), { flag: 'wx' })
  }
  return { directory: join(destination, root), sha256: createHash('sha256').update(bytes).digest('hex') }
}

export async function extractStudioArchive(
  file: string,
  destination: string,
  kind: 'project-template' | 'knowledge',
  format: StudioArchiveFormat,
): Promise<{ readonly directory: string; readonly sha256: string }> {
  const names = kind === 'knowledge' ? ['manifest.json'] : ['template.json', 'manifest.json']
  return format === '7z' ? extractSevenZipArchive(file, destination, names) : extractZipArchive(file, destination, names)
}
