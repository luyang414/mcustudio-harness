/** Watch the project clock config by directory, not by file inode. */
import { watch } from 'node:fs'

export function watchProjectClockConfig(
  projectRoot: string,
  onChange: () => void,
  debounceMs = 300,
): () => void {
  let timer: NodeJS.Timeout | undefined
  let watcher: ReturnType<typeof watch>
  try {
    watcher = watch(projectRoot, { persistent: false }, (_event, filename) => {
      if (filename?.toString() !== 'mcustudio.json') return
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        onChange()
      }, debounceMs)
    })
  } catch {
    return () => undefined
  }
  watcher.on('error', () => undefined)
  return () => {
    if (timer !== undefined) clearTimeout(timer)
    watcher.close()
  }
}

export function createProjectClockWatch(onChange: (sessionId: string) => void, debounceMs = 300) {
  let target: { projectRoot: string; sessionId: string; stop: () => void } | undefined
  const close = (): void => {
    target?.stop()
    target = undefined
  }
  return {
    readSnapshot<T>(projectRoot: string, sessionId: string, read: () => T): T {
      if (target?.projectRoot !== projectRoot || target.sessionId !== sessionId) {
        close()
        const stop = watchProjectClockConfig(projectRoot, () => onChange(sessionId), debounceMs)
        target = { projectRoot, sessionId, stop }
      }
      return read()
    },
    close,
  }
}
