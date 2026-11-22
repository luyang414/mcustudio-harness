import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const runName = /^(?:pack|cdp)-([1-9]\d*)-[A-Za-z0-9]{6}$/u
const retentionMs = 24 * 60 * 60 * 1000
const ownerFile = '.owner.json'

function pidIsValid(pid) {
  return Number.isInteger(pid) && pid > 0 && pid <= 0x7fffffff
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

function ordinaryDirectory(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat !== undefined && (!stat.isDirectory() || realpathSync.native(path) !== path)) {
    throw new Error(`Refusing to use linked or invalid temporary directory: ${path}`)
  }
  return stat
}

function removeRun(dir, identity) {
  const current = ordinaryDirectory(dir)
  if (current === undefined) return
  if (current.dev !== identity.dev || current.ino !== identity.ino) {
    throw new Error(`Refusing to remove replaced temporary directory: ${dir}`)
  }
  const work = join(dir, 'work')
  if (ordinaryDirectory(work) !== undefined) {
    rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
  }
  unlinkSync(join(dir, ownerFile))
  rmdirSync(dir)
}

function reclaimAbandonedRuns(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const match = runName.exec(entry.name)
    if (!entry.isDirectory() || match === null) continue
    const dir = join(root, entry.name)
    try {
      const identity = ordinaryDirectory(dir)
      if (identity === undefined) continue
      const marker = join(dir, ownerFile)
      const stat = lstatSync(marker, { throwIfNoEntry: false })
      if (!stat?.isFile() || stat.size > 256 || Date.now() - stat.mtimeMs < retentionMs) continue
      const owner = JSON.parse(readFileSync(marker, 'utf8'))
      if (owner?.version !== 1 || owner.pid !== Number(match[1]) || !pidIsValid(owner.pid)
        || (owner.childPid !== undefined && !pidIsValid(owner.childPid))) continue
      if (processIsAlive(owner.pid) || (owner.childPid !== undefined && processIsAlive(owner.childPid))) continue
      removeRun(dir, identity)
    } catch (error) {
      if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) {
        console.warn(`Could not reclaim temporary run ${dir}: ${error.message}`)
      }
    }
  }
}

export function createRunTemp(kind, parent = tmpdir()) {
  if (kind !== 'pack' && kind !== 'cdp') throw new Error(`Unknown temporary run kind: ${kind}`)
  const root = join(realpathSync.native(parent), 'mcustudio-runs-v1')
  mkdirSync(root, { recursive: true, mode: 0o700 })
  ordinaryDirectory(root)
  reclaimAbandonedRuns(root)
  const dir = mkdtempSync(join(root, `${kind}-${process.pid}-`))
  const identity = ordinaryDirectory(dir)
  const marker = join(dir, ownerFile)
  const path = join(dir, 'work')
  const owner = { version: 1, pid: process.pid }
  writeFileSync(marker, JSON.stringify(owner), { flag: 'wx' })
  mkdirSync(path)
  let disposed = false
  return {
    path,
    trackProcess(childPid) {
      if (!pidIsValid(childPid) || disposed) throw new Error('Invalid temporary run child process')
      owner.childPid = childPid
      writeFileSync(marker, JSON.stringify(owner))
    },
    dispose() {
      if (disposed) return true
      if (owner.childPid !== undefined && processIsAlive(owner.childPid)) return false
      if (dirname(dir) !== root || ordinaryDirectory(root) === undefined) {
        throw new Error(`Temporary directory parent changed: ${dir}`)
      }
      removeRun(dir, identity)
      disposed = true
      return true
    },
  }
}
