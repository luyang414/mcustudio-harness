import { describe, expect, it } from 'vitest'
import { studioSessionList, studioWorkspace, type StudioSessionCatalog } from '../src/platform/studio-sessions'

const projectA = { workspaceId: 'a', path: 'D:\\firmware\\A', sessionIds: ['a:history', 'a:draft', 'a:archive', 'a:subagent'] }
const projectB = { workspaceId: 'b', path: 'D:\\firmware\\B', sessionIds: ['b:history'] }
const workspaces = [projectA, projectB]
const catalog: StudioSessionCatalog = {
  byId: {
    'a:history': { displayTitle: '工程 A 历史', blank: false, retainedBy: {} },
    'a:draft': { displayTitle: '', blank: true, retainedBy: { mainView: 1 } },
    'a:archive': { displayTitle: '已归档', blank: false, retainedBy: {} },
    'a:subagent': { displayTitle: '子会话', blank: false, origin: 'subagent', retainedBy: {} },
    'b:history': { displayTitle: '工程 B 历史', blank: false, retainedBy: {} },
  },
}

describe('MCU Studio project session list', () => {
  it('keeps selection and rows scoped to the current project', () => {
    const archive = ['a:archive']
    expect(studioSessionList(studioWorkspace(workspaces, 'd:/firmware/a/'), catalog, archive)).toEqual({
      rows: [{ id: 'a:history', title: '工程 A 历史' }, { id: 'a:draft', title: '新会话' }],
      selectedId: 'a:draft',
    })
    expect(studioSessionList(studioWorkspace(workspaces, projectB.path), catalog, archive)).toEqual({
      rows: [{ id: 'b:history', title: '工程 B 历史' }],
      selectedId: undefined,
    })
  })

  it('does not substitute another project during reload and hides unselected blanks', () => {
    expect(studioWorkspace(workspaces, undefined)).toBeUndefined()
    expect(studioWorkspace(workspaces, 'D:/firmware/AB')).toBeUndefined()
    const nextCatalog: StudioSessionCatalog = {
      byId: {
        ...catalog.byId,
        'a:history': { displayTitle: '工程 A 历史', blank: false, retainedBy: { mainView: 1 } },
        'a:draft': { displayTitle: '', blank: true, retainedBy: {} },
      },
    }
    expect(studioSessionList(projectA, nextCatalog, ['a:archive'])).toEqual({
      rows: [{ id: 'a:history', title: '工程 A 历史' }],
      selectedId: 'a:history',
    })
  })
})
