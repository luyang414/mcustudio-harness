import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi, expect, it } from 'vitest'
import { startDevReload } from '../src/dev-reload.js'

it('信号文件触发渲染层刷新与 Host 重启，启动前的旧内容不算信号', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'dev-reload-'))
  const reload = vi.fn()
  const restartHost = vi.fn(async () => true)
  const log = vi.fn()
  try {
    writeFileSync(join(directory, 'reload'), 'stale')
    writeFileSync(join(directory, 'host-restart'), 'stale')
    const handle = startDevReload({ directory, reload, restartHost, log })
    await new Promise(resolve => setTimeout(resolve, 600))
    expect(reload).not.toHaveBeenCalled()
    expect(restartHost).not.toHaveBeenCalled()

    writeFileSync(join(directory, 'reload'), 'reload-1')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1), { timeout: 5_000 })
    expect(log).toHaveBeenCalledWith('渲染层已刷新')

    writeFileSync(join(directory, 'host-restart'), 'host-1')
    await vi.waitFor(() => expect(restartHost).toHaveBeenCalledTimes(1), { timeout: 5_000 })
    expect(log).toHaveBeenCalledWith('Host 已重启')

    handle.stop()
    writeFileSync(join(directory, 'reload'), 'reload-2')
    await new Promise(resolve => setTimeout(resolve, 700))
    expect(reload).toHaveBeenCalledTimes(1)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
