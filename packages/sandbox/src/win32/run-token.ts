/** Shared token runner; extracted from the DSH-005 port (MIT): suspended creation, Job and bounded streaming. */
import { StringDecoder } from 'node:string_decoder'
import type { CommandOutputListener } from '../command-output.js'
import type { NativePtr, Win32Bindings } from './ffi.js'
import { drainPipe, spawnRestricted, waitForExit } from './process.js'
import type { AclRunResult } from './sandbox.js'

const PIPE_GRACE_MS = 250

export async function runWithToken(api: Win32Bindings, token: NativePtr, command: string, args: readonly string[], applicationName: string, options: {
  cwd: string
  env: Record<string, string>
  timeoutMs: number
  outputCapBytes: number
  signal?: AbortSignal
  onOutput?: CommandOutputListener
}): Promise<AclRunResult> {
  const child = spawnRestricted(api, token, {
    applicationName,
    command,
    args,
    cwd: options.cwd,
    env: options.env,
  })
  const drainStop = new AbortController()
  const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') }
  const progress = { stdout: '', stderr: '', truncated: false }
  const collect = (stream: 'stdout' | 'stderr') => (chunk: Buffer, truncated: boolean): void => {
    progress[stream] += decoders[stream].write(chunk)
    progress.truncated ||= truncated
    if (!options.signal?.aborted) options.onOutput?.({ ...progress })
  }
  const stdoutPromise = drainPipe(api, child.stdoutRead, options.outputCapBytes, drainStop.signal, collect('stdout'))
  const stderrPromise = drainPipe(api, child.stderrRead, options.outputCapBytes, drainStop.signal, collect('stderr'))
  let exit: Awaited<ReturnType<typeof waitForExit>>
  try {
    exit = await waitForExit(api, child.process, child.job, {
      timeoutMs: options.timeoutMs,
      ...options.signal === undefined ? {} : { signal: options.signal },
    })
  } catch (error) {
    // 等待失败时先停掉 drain，避免管道句柄悬挂。
    drainStop.abort()
    await Promise.allSettled([stdoutPromise, stderrPromise])
    throw error
  }
  // 子进程已退出：给管道一个宽限窗口，避免后台孙进程持有写端导致永远等不到 EOF。
  const grace = setTimeout(() => drainStop.abort(), PIPE_GRACE_MS)
  let stdout: string
  let stderr: string
  let truncated: boolean
  try {
    const [out, err] = await Promise.all([stdoutPromise, stderrPromise])
    stdout = out.data.toString('utf8')
    stderr = err.data.toString('utf8')
    truncated = out.truncated || err.truncated
    if (!options.signal?.aborted) options.onOutput?.({ stdout, stderr, truncated })
  } finally {
    clearTimeout(grace)
  }
  return {
    exitCode: exit.exitCode,
    stdout,
    stderr,
    timedOut: exit.timedOut,
    truncated,
    aborted: exit.aborted,
  }
}
