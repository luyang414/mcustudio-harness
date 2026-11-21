import { describe, expect, it, vi } from 'vitest'
import { readProjectWorkspace } from '../src/mcu/ProjectWorkspaceView'

const root = 'D:\\firmware'
const overview = { root, projectId: 'project-a' }
const active = {
  hostInstanceId: 'host-a',
  snapshot: { coding: { workspaceId: 'workspace-a', sessionId: 'session-a', workspaceRoot: root } },
}
const mounted = 'workspace-a:session-a'

describe('工程会话视图读取', () => {
  it('读取当前会话所属工程', async () => {
    const readOverview = vi.fn().mockResolvedValue(overview)
    const result = await readProjectWorkspace(async () => active, readOverview, mounted, new AbortController().signal)
    expect(result?.overview).toEqual(overview)
  })

  it('其他工作区的同名会话无法读取工程', async () => {
    const readOverview = vi.fn().mockResolvedValue(overview)
    const result = await readProjectWorkspace(async () => active, readOverview, 'workspace-b:session-a', new AbortController().signal)
    expect(result).toBeUndefined()
    expect(readOverview).not.toHaveBeenCalled()
  })

  it('丢弃读取期间切换会话后返回的工程资料', async () => {
    const other = { ...active, snapshot: { coding: { ...active.snapshot.coding, sessionId: 'session-b' } } }
    const getView = vi.fn().mockResolvedValueOnce(active).mockResolvedValueOnce(other)
    const result = await readProjectWorkspace(getView, async () => overview, mounted, new AbortController().signal)
    expect(result).toBeUndefined()
  })

  it('丢弃由其他工程返回的概览', async () => {
    const result = await readProjectWorkspace(async () => active, async () => ({ ...overview, root: 'D:\\other' }), mounted, new AbortController().signal)
    expect(result).toBeUndefined()
  })

  it('丢弃视图卸载后到达的读取结果', async () => {
    const abort = new AbortController()
    async function readOverview() {
      abort.abort()
      return overview
    }
    const result = await readProjectWorkspace(async () => active, readOverview, mounted, abort.signal)
    expect(result).toBeUndefined()
  })
})
