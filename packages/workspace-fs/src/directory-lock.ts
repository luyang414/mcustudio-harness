import { randomUUID } from 'node:crypto'
import { lstatSync, mkdtempSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export function sleepSync(milliseconds: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds)
}

export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH'
  }
}

/** An exclusive lock shared across processes, with recovery for exited owners. */
export function acquireDirectoryLock(directory: string, deadline: number, busy: (message: string) => never): () => void {
  const owner = `${process.pid}-${randomUUID()}`
  const staging = mkdtempSync(`${directory}-`)
  const removeEmptyLock = () => {
    try { rmdirSync(directory) }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST' && code !== 'EBUSY'
        && code !== 'EPERM' && code !== 'EACCES') throw error
    }
  }
  try {
    writeFileSync(join(staging, owner), '', { flag: 'wx', mode: 0o600 })
    for (;;) {
      try {
        // Publish a non-empty directory in one rename. An active owner
        // cannot be replaced by another contender.
        renameSync(staging, directory)
        return () => {
          rmSync(join(directory, owner), { force: true })
          removeEmptyLock()
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EEXIST' && code !== 'ENOTEMPTY' && code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') throw error
      }
      const contents = lstatSync(directory, { throwIfNoEntry: false })
      if (contents !== undefined) {
        if (!contents.isDirectory()) busy('lock is not a directory')
        let markers: string[]
        try { markers = readdirSync(directory) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
          markers = []
        }
        for (const marker of markers) {
          const pid = Number(/^(\d+)-[\da-f-]{36}$/u.exec(marker)?.[1])
          if (Number.isSafeInteger(pid) && pid > 0 && pid <= 0x7fffffff && !processAlive(pid)) {
            rmSync(join(directory, marker), { force: true })
          }
        }
        // Removing an empty directory cannot unlink a newer owner's marker.
        removeEmptyLock()
      }
      if (Date.now() >= deadline) busy('another store operation is in progress')
      sleepSync(25)
    }
  } finally {
    try {
      rmSync(join(staging, owner), { force: true })
      rmdirSync(staging)
    } catch { /* A staging name is private to this attempt and never grants ownership. */ }
  }
}
