import { closeSync, openSync, readFileSync, readdirSync, writeSync } from 'node:fs'
import { join, relative } from 'node:path'
import { deflateRawSync } from 'node:zlib'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index++) {
    let value = index
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

const crc32 = (buffer) => {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

// ZIP stores DOS timestamps per entry. A fixed value keeps the archive bytes
// identical when the same files are packed from different checkouts.
const FIXED_TIME = 0
const FIXED_DATE = 0x21

export function writeZipArchive({ root, prefix, archivePath }) {
  const files = []
  const visit = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const full = join(directory, entry.name)
      if (entry.isDirectory()) {
        visit(full)
        continue
      }
      files.push({
        path: `${prefix}/${relative(root, full).replace(/\\/g, '/')}`,
        full
      })
    }
  }
  visit(root)
  files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0)

  const fd = openSync(archivePath, 'w')
  const central = []
  let offset = 0
  try {
    for (const file of files) {
      const raw = readFileSync(file.full)
      const compressed = deflateRawSync(raw, { level: 6 })
      const useDeflate = compressed.length < raw.length
      const data = useDeflate ? compressed : raw
      const method = useDeflate ? 8 : 0
      const crc = crc32(raw)
      const name = Buffer.from(file.path, 'utf8')
      const local = Buffer.alloc(30)
      local.writeUInt32LE(0x04034b50, 0)
      local.writeUInt16LE(20, 4)
      local.writeUInt16LE(0x0800, 6)
      local.writeUInt16LE(method, 8)
      local.writeUInt16LE(FIXED_TIME, 10)
      local.writeUInt16LE(FIXED_DATE, 12)
      local.writeUInt32LE(crc, 14)
      local.writeUInt32LE(data.length, 18)
      local.writeUInt32LE(raw.length, 22)
      local.writeUInt16LE(name.length, 26)
      local.writeUInt16LE(0, 28)
      writeSync(fd, local)
      writeSync(fd, name)
      writeSync(fd, data)
      central.push({ name, crc, compressed: data.length, raw: raw.length, method, offset })
      offset += local.length + name.length + data.length
    }
    const centralStart = offset
    for (const entry of central) {
      const header = Buffer.alloc(46)
      header.writeUInt32LE(0x02014b50, 0)
      header.writeUInt16LE(20, 4)
      header.writeUInt16LE(20, 6)
      header.writeUInt16LE(0x0800, 8)
      header.writeUInt16LE(entry.method, 10)
      header.writeUInt16LE(FIXED_TIME, 12)
      header.writeUInt16LE(FIXED_DATE, 14)
      header.writeUInt32LE(entry.crc, 16)
      header.writeUInt32LE(entry.compressed, 20)
      header.writeUInt32LE(entry.raw, 24)
      header.writeUInt16LE(entry.name.length, 28)
      header.writeUInt16LE(0, 30)
      header.writeUInt16LE(0, 32)
      header.writeUInt16LE(0, 34)
      header.writeUInt16LE(0, 36)
      header.writeUInt32LE(0, 38)
      header.writeUInt32LE(entry.offset, 42)
      writeSync(fd, header)
      writeSync(fd, entry.name)
      offset += header.length + entry.name.length
    }
    const end = Buffer.alloc(22)
    end.writeUInt32LE(0x06054b50, 0)
    end.writeUInt16LE(0, 4)
    end.writeUInt16LE(0, 6)
    end.writeUInt16LE(central.length, 8)
    end.writeUInt16LE(central.length, 10)
    end.writeUInt32LE(offset - centralStart, 12)
    end.writeUInt32LE(centralStart, 16)
    end.writeUInt16LE(0, 20)
    writeSync(fd, end)
  } finally {
    closeSync(fd)
  }
  return { files: files.length }
}
