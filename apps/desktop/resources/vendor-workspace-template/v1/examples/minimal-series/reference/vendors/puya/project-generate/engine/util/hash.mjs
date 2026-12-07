import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, readlinkSync } from 'node:fs'
import { join, relative, sep } from 'node:path'

export function sha256Bytes(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

export function sha256Text(text) {
  return sha256Bytes(Buffer.from(text, 'utf8'))
}

export function sha256File(file) {
  return sha256Bytes(readFileSync(file))
}

export function sha256Tree(root) {
  const hash = createHash('sha256')
  const visit = (directory) => {
    const entries = readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      const full = join(directory, entry.name)
      const rel = relative(root, full).split(sep).join('/')
      if (entry.isSymbolicLink()) {
        hash.update(`L\0${rel}\0${readlinkSync(full)}\0`)
      } else if (entry.isDirectory()) {
        hash.update(`D\0${rel}\0`)
        visit(full)
      } else if (entry.isFile()) {
        const bytes = readFileSync(full)
        hash.update(`F\0${rel}\0${bytes.length}\0`)
        hash.update(bytes)
      }
    }
  }
  visit(root)
  return `sha256:${hash.digest('hex')}`
}
