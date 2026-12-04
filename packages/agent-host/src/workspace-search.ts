import { opendir, open, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { Worker } from 'node:worker_threads'
import { protectedWorkspaceName, workspacePath } from '@agent-desktop/workspace-fs'

const FILE_BYTES = 1024 * 1024
const SCAN_BYTES = 16 * FILE_BYTES
const ENTRY_LIMIT = 4000
const MATCH_LIMIT = 200
const OUTPUT_CHARS = 64 * 1024

// Only this fixed program runs in the worker. Model input is data, never source.
const matcherSource = `
import { parentPort, workerData } from 'node:worker_threads';
const expression = new RegExp(workerData, 'i');
parentPort.on('message', ({ text, limit, chars }) => {
  const matches = [];
  let clipped = false;
  const lines = text.split('\\n');
  for (let i = 0; i < lines.length; i++) {
    if (!expression.test(lines[i])) continue;
    const line = lines[i].slice(0, 2000);
    if (line.length < lines[i].length) clipped = true;
    const match = (i + 1) + ': ' + line;
    if (matches.length >= limit || match.length > chars) { clipped = true; break; }
    matches.push(match);
    chars -= match.length;
  }
  parentPort.postMessage({ matches, clipped });
});`

export interface WorkspaceSearchResult {
  matches: string[]
  truncated: boolean
  skippedFiles: number
}

/** Bounded reads plus a terminable regex worker keep the single Host responsive. */
export async function searchWorkspace(root: string, pattern: string, start = '.', signal?: AbortSignal): Promise<WorkspaceSearchResult> {
  if (pattern.length > 1024) throw new Error('search pattern is too long (maximum 1024 characters)')
  try { new RegExp(pattern, 'i') } catch { throw new Error('invalid search pattern') }
  if (signal?.aborted) throw new Error('search aborted')
  workspacePath(root, start)
  const worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(matcherSource)}`), {
    workerData: pattern, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 64 },
  })
  const result: WorkspaceSearchResult = { matches: [], truncated: false, skippedFiles: 0 }
  let closing = false
  let stopped: Error | undefined
  let rejectMatch: ((error: Error) => void) | undefined
  const stop = (error: Error) => {
    if (stopped !== undefined || closing) return
    stopped = error
    rejectMatch?.(error)
    void worker.terminate()
  }
  const abort = () => stop(new Error('search aborted'))
  const timer = setTimeout(() => stop(new Error('search timed out')), 3000)
  signal?.addEventListener('abort', abort, { once: true })
  worker.on('error', stop)
  worker.on('exit', () => { if (stopped === undefined) stop(new Error('search worker exited')) })
  const check = () => { if (stopped !== undefined) throw stopped }
  let entries = 0
  let bytes = 0
  let outputChars = 0
  const match = (text: string, prefix: string): Promise<{ matches: string[]; clipped: boolean }> => new Promise((resolve, reject) => {
    rejectMatch = reject
    worker.once('message', resolve)
    // Reserve path prefixes as well as text within the total output budget.
    worker.postMessage({ text, limit: MATCH_LIMIT - result.matches.length,
      chars: Math.max(0, OUTPUT_CHARS - outputChars - prefix.length * (MATCH_LIMIT - result.matches.length)) })
  })
  const walk = async (path: string): Promise<void> => {
    check()
    if (entries >= ENTRY_LIMIT || bytes >= SCAN_BYTES || result.matches.length >= MATCH_LIMIT || outputChars >= OUTPUT_CHARS) {
      result.truncated = true
      return
    }
    entries++
    const absolute = workspacePath(root, path)
    const info = await stat(absolute)
    check()
    if (info.isFile()) {
      if (info.size > FILE_BYTES || bytes + info.size > SCAN_BYTES) {
        result.skippedFiles++; result.truncated = true
        return
      }
      const file = await open(absolute, 'r')
      let text: string
      try {
        const buffer = Buffer.alloc(FILE_BYTES + 1)
        let length = 0
        while (length < buffer.length) {
          check()
          const { bytesRead } = await file.read(buffer, length, buffer.length - length, null)
          if (bytesRead === 0) break
          length += bytesRead
        }
        bytes += length
        if (length > FILE_BYTES || bytes > SCAN_BYTES || buffer.subarray(0, length).includes(0)) {
          result.skippedFiles++; result.truncated = true
          return
        }
        text = buffer.toString('utf8', 0, length)
      } finally { await file.close() }
      check()
      const prefix = `${relative(root, absolute).replaceAll('\\', '/')}:`
      const found = await match(text, prefix)
      rejectMatch = undefined
      for (const line of found.matches) {
        const formatted = prefix + line
        result.matches.push(formatted)
        outputChars += formatted.length
      }
      result.truncated ||= found.clipped
    } else if (info.isDirectory()) {
      const directory = await opendir(absolute)
      for await (const entry of directory) {
        check()
        if (entries >= ENTRY_LIMIT || bytes >= SCAN_BYTES || result.matches.length >= MATCH_LIMIT || outputChars >= OUTPUT_CHARS) {
          result.truncated = true
          break
        }
        if (entry.name === 'node_modules' || protectedWorkspaceName(entry.name) || entry.isSymbolicLink()) continue
        try { await walk(join(path, entry.name)) } catch (error) {
          check()
          // Unreadable/unsafe entries remain visibly incomplete, never a complete negative search.
          if (!(error instanceof Error)) throw error
          result.skippedFiles++; result.truncated = true
        }
      }
    }
  }
  try {
    if (signal?.aborted) abort()
    await walk(start)
    check()
    return result
  } finally {
    closing = true
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    await worker.terminate()
  }
}
