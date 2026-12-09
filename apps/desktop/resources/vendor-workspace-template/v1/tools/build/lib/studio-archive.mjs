import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import sevenZip from '7zip-bin'
import { listFiles, readZip, sha256Bytes, writeZip } from './studio-assets.mjs'

export const DEFAULT_ARCHIVE_FORMAT = '7z'
export const ARCHIVE_FORMATS = new Set(['7z', 'zip'])

const MAX_ENTRIES = 10_000
const MAX_TOTAL_BYTES = 512 * 1024 * 1024
const MAX_FILE_BYTES = 256 * 1024 * 1024
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024
const MAX_LIST_BYTES = 16 * 1024 * 1024

function run7z(command, args, { cwd, label }) {
  try {
    return execFileSync(sevenZip.path7za, [command, '-t7z', '-bd', '-sccUTF-8', ...args], {
      cwd, maxBuffer: MAX_LIST_BYTES, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: 120_000,
    })
  } catch (cause) {
    throw new Error('7z ' + label + '失败', { cause })
  }
}

function validPath(path) {
  if (path === '' || path.length > 1024 || /[<>:"|?*\x00-\x1f\x7f]/u.test(path)) return false
  return path.split('/').every(part => part !== '' && !/[ .]$/u.test(part)
    && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(part))
}

function listSevenZip(archivePath) {
  const output = run7z('l', ['-p-', '-slt', '-ba', archivePath], { label: '读取文件清单' })
    .toString('utf8').replace(/[\r\n]+$/u, '')
  const records = output === '' ? [] : output.split(/\r?\n\r?\n/u)
  if (records.length > MAX_ENTRIES) throw new Error('7z 条目数量超过上限')
  const seen = new Set()
  const files = new Map()
  let total = 0
  for (const record of records) {
    const fields = new Map()
    for (const line of record.split(/\r?\n/u)) {
      const split = line.indexOf(' = ')
      if (split <= 0 || fields.has(line.slice(0, split))) throw new Error('7z 文件清单无效')
      fields.set(line.slice(0, split), line.slice(split + 3))
    }
    const path = fields.get('Path')?.replaceAll('\\', '/') ?? ''
    const size = Number(fields.get('Size'))
    const attributes = fields.get('Attributes') ?? ''
    if (!validPath(path) || seen.has(path.toLowerCase())
      || fields.get('Encrypted') !== '-' || fields.has('Symbolic Link') || fields.has('Hard Link')
      || fields.get('Anti') === '+' || attributes.includes('L') || /(?:^|\s)[lbpcs][rwxstST-]{9}(?:\s|$)/u.test(attributes)) {
      throw new Error('7z 含不安全、加密或重复条目：' + path)
    }
    if (!/^\d+$/u.test(fields.get('Size') ?? '') || !Number.isSafeInteger(size) || size > MAX_FILE_BYTES) {
      throw new Error('7z 条目大小无效：' + path)
    }
    seen.add(path.toLowerCase())
    total += size
    if (total > MAX_TOTAL_BYTES) throw new Error('7z 解压总量超过上限')
    if (fields.get('Folder') === '+' || attributes.startsWith('D')) {
      if (size !== 0) throw new Error('7z 目录条目包含文件数据：' + path)
    } else {
      files.set(path, size)
    }
  }
  return files
}

export function readArchiveManifest(format, archivePath, bytes, manifestPath = 'manifest.json') {
  if (!ARCHIVE_FORMATS.has(format)) throw new Error('不支持的归档格式：' + format)
  if (format === 'zip') return readZip(bytes).get(manifestPath)
  if (bytes.length > MAX_TOTAL_BYTES) throw new Error('7z 归档超过大小上限')
  const size = listSevenZip(archivePath).get(manifestPath)
  if (size === undefined) return undefined
  if (size > MAX_MANIFEST_BYTES) throw new Error('7z 清单超过大小上限')
  const manifest = run7z('x', ['-p-', '-so', '-spd', archivePath, manifestPath], { label: '读取清单' })
  if (manifest.length !== size) throw new Error('7z 清单大小不符')
  return manifest
}

function verifyEntries(actual, expected) {
  if (actual.size !== expected.length) throw new Error('归档文件数量与清单不一致')
  for (const entry of expected) {
    if (actual.get(entry.path) !== entry.sha256) throw new Error('归档文件与清单不一致：' + entry.path)
  }
}

/** 归档格式只影响传输字节，包内容指纹仍由清单和文件决定。 */
export function writeStudioArchive(format, archivePath, source) {
  if (!ARCHIVE_FORMATS.has(format)) throw new Error('不支持的归档格式：' + format)
  const files = listFiles(source)
  if (!files.some(entry => entry.path === 'manifest.json')) throw new Error('归档根目录缺少 manifest.json')
  const path = resolve(archivePath)
  if (format === 'zip') {
    const archive = writeZip(path, files.map(file => ({ path: file.path, data: readFileSync(file.full) })))
    const actual = new Map([...readZip(archive.buffer)].map(([name, bytes]) => [name, sha256Bytes(bytes)]))
    verifyEntries(actual, files)
    return { path, archiveFormat: format, bytes: archive.bytes, sha256: 'sha256:' + archive.sha256 }
  }
  const scratch = mkdtempSync(join(tmpdir(), 'studio-pack-7z-'))
  try {
    if (files.some(entry => !validPath(entry.path))) throw new Error('7z 待打包文件路径无效')
    const listPath = join(scratch, 'files.txt')
    writeFileSync(listPath, files.map(file => file.path).join('\n') + '\n', 'utf8')
    run7z('a', ['-mx=9', '-mmt=2', '-mtc=off', '-mtm=off', '-mta=off', '-spd', '-scsUTF-8', path, '@' + listPath], {
      cwd: source, label: '打包',
    })
    const entries = listSevenZip(path)
    if (entries.size !== files.length || files.some(file => entries.get(file.path) !== file.bytes)) {
      throw new Error('7z 文件清单与待打包文件不一致')
    }
    const extracted = join(scratch, 'verify')
    run7z('x', ['-p-', '-o' + extracted, path], { label: '校验解压' })
    verifyEntries(new Map(listFiles(extracted).map(file => [file.path, file.sha256])), files)
    const bytes = readFileSync(path)
    return { path, archiveFormat: format, bytes: bytes.length, sha256: 'sha256:' + sha256Bytes(bytes) }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
