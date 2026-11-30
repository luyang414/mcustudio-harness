import { randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, linkSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Publish a new project config exclusively. Recheck the caller's root identity before publishing. */
export function publishNewProjectConfig(root: string, text: string, assertCurrent: () => void): void {
  assertCurrent()
  const temporary = join(root, `.mcustudio-${randomUUID()}.tmp`)
  const fd = openSync(temporary, 'wx', 0o666)
  try {
    try {
      writeFileSync(fd, text, 'utf8')
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    assertCurrent()
    linkSync(temporary, join(root, 'mcustudio.json'))
  } finally {
    try { rmSync(temporary, { force: true }) } catch { /* Preserve the publication result. */ }
  }
}
