import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectHardware, ProjectPanelView } from '../src/mcu/ProjectWorkspaceView'
import { refreshProjectData, resetProjectDataForTests } from '../src/mcu/project-store'

describe('ProjectPanelView', () => {
  afterEach(() => {
    resetProjectDataForTests()
    vi.unstubAllGlobals()
  })

  it('renders one project tab with an engineering/hardware switch and no enlarge control', () => {
    const html = renderToStaticMarkup(<ProjectPanelView />)
    expect(html).toContain('aria-label="项目"')
    expect(html).toContain('工程')
    expect(html).toContain('硬件')
    expect(html).not.toContain('放大')
    expect(html).not.toContain('收窄')
  })

  it('shows the board import action alongside the current project hardware views', () => {
    vi.stubGlobal('window', { mcuDesktop: { mcu: { boardImport: {} } } })
    const html = renderToStaticMarkup(<ProjectHardware
      overview={{ root: 'D:/work/existing', projectId: 'existing', detailsRevision: null }}
      knowledge={{ installed: [], project: [], targets: [] }} sessionId={undefined} refreshToken={0}
    />)
    expect(html).toContain('aria-label="板卡资料"')
    expect(html).toContain('>关联板卡</button>')
  })

  it('shows detected project facts and one association action for an existing project', async () => {
    const target = { part: 'PY32F072R1BT7-E', source: 'legacy-config', evidence: 'demo.mcustudio' }
    vi.stubGlobal('window', { mcuDesktop: { mcu: {
      projectInfo: async () => ({
        root: 'D:/work/existing', projectId: 'existing', displayName: 'Existing',
        mcuDetection: { status: 'detected', detected: target, candidates: [target] },
        buildEntries: [{ path: 'MDK-ARM/demo.uvprojx', toolchain: 'MDK-ARM' }],
        details: {}, detailsRevision: null,
      }),
      knowledgeSkills: { list: async () => ({ installed: [], project: [], targets: [],
        offlineProjects: [{ opId: 'offline', projectRoot: 'D:/offline', pins: [] }] }) },
    } } })
    await refreshProjectData(true, true)
    const html = renderToStaticMarkup(<ProjectPanelView />)
    expect(html).toContain('MDK-ARM/demo.uvprojx')
    expect(html).toContain('>编辑工程信息</button>')
    expect(html).toContain('demo.mcustudio')
    expect(html).toContain('关联知识包')
    expect(html).not.toContain('导入工程配置')
    expect(html).not.toContain('离线工程登记')
    expect(html).not.toContain('工程已创建')
  })

  it('renders a pinned knowledge package as a titled card with version, status and actions', async () => {
    const target = { part: 'PY32F072R1BT7-E', source: 'legacy-config', evidence: 'demo.mcustudio' }
    const pin = { skillId: 'kb-mcu-puya-py32f072e', version: '0.1.32', contentFingerprint: 'sha256:kb' }
    vi.stubGlobal('window', { mcuDesktop: { mcu: {
      projectInfo: async () => ({
        root: 'D:/work/existing', projectId: 'existing', displayName: 'Existing',
        mcuDetection: { status: 'detected', detected: target, candidates: [target] },
        buildEntries: [{ path: 'MDK-ARM/demo.uvprojx', toolchain: 'MDK-ARM' }],
        details: {}, detailsRevision: null,
      }),
      knowledgeSkills: { list: async () => ({
        installed: [{ ...pin, title: '普冉 PY32F072E 知识包', pinned: true, installedAt: '2026-12-02T00:00:00Z' }],
        project: [pin], targets: [],
      }) },
    } } })
    await refreshProjectData(true, true)
    const html = renderToStaticMarkup(<ProjectPanelView />)
    expect(html).toContain('普冉 PY32F072E 知识包')
    expect(html).toContain('v0.1.32')
    expect(html).toContain('可用')
    expect(html).toContain('查看知识包')
    expect(html).toContain('更换关联')
    expect(html).not.toContain('管理关联')
  })

  it('marks an uninstalled locked knowledge package and offers to clear the stale lock', async () => {
    const pin = { skillId: 'kb-mcu-puya-py32f072e', version: '0.1.41', contentFingerprint: 'sha256:missing' }
    vi.stubGlobal('window', { mcuDesktop: { mcu: {
      projectInfo: async () => ({
        root: 'D:/work/existing', projectId: 'existing', displayName: 'Existing',
        buildEntries: [{ path: 'MDK-ARM/demo.uvprojx', toolchain: 'MDK-ARM' }],
        details: { hardware: { part: 'PY32F072R1BT7-E', packageName: 'LQFP64' } }, detailsRevision: null,
      }),
      knowledgeSkills: { list: async () => ({
        installed: [{ ...pin, version: '0.1.42', contentFingerprint: 'sha256:installed', pinned: false, installedAt: '2026-12-02T00:00:00Z' }],
        project: [pin], targets: [],
      }) },
    } } })
    await refreshProjectData(true, true)
    const html = renderToStaticMarkup(<ProjectPanelView />)
    expect(html).toContain('未安装')
    expect(html).toContain('工作区仍可打开')
    expect(html).toContain('清除失效锁定')
  })

  it.each([
    ['disabled', '未启用', '启用检查器'],
    ['enabled', '写入文件后自动检查', '停用检查器'],
    ['unavailable', '配置或脚本不可用', undefined],
  ])('renders the project checker when its authorization is %s', async (state, message, action) => {
    vi.stubGlobal('window', { mcuDesktop: { mcu: {
      projectInfo: async () => ({
        root: 'D:/work/existing', projectId: 'existing', displayName: 'Existing',
        projectHook: { state, ...(action === undefined ? {} : { revision: 'a'.repeat(64) }) },
      }),
      knowledgeSkills: { list: async () => ({ installed: [], project: [], targets: [] }) },
    } } })
    await refreshProjectData(true, true)
    const html = renderToStaticMarkup(<ProjectPanelView />)
    expect(html).toContain('工程检查器')
    expect(html).toContain(message)
    if (action === undefined) {
      expect(html).not.toContain('启用检查器')
      expect(html).not.toContain('停用检查器')
    } else {
      expect(html).toContain(action)
    }
  })

  it('shows the saved toolchain as the current choice when multiple project files exist', async () => {
    vi.stubGlobal('window', { mcuDesktop: { mcu: {
      projectInfo: async () => ({
        root: 'D:/work/existing', projectId: 'existing', displayName: 'Existing', detailsRevision: null,
        metadata: { toolchain: 'IAR', library: 'LL', sdkVersion: '1.1.4', driverCopy: 'all' },
        buildEntries: [{ path: 'demo.uvprojx', toolchain: 'MDK-ARM' }, { path: 'demo.ewp', toolchain: 'IAR' }],
      }),
      knowledgeSkills: { list: async () => ({ installed: [], project: [], targets: [] }) },
    } } })
    await refreshProjectData(true, true)
    const html = renderToStaticMarkup(<ProjectPanelView />)
    expect(html).toContain('<dt>工具链</dt><dd>IAR</dd>')
    expect(html).toContain('demo.uvprojx')
    expect(html).toContain('demo.ewp')
    expect(html).toContain('<dt>SDK 版本</dt><dd>1.1.4</dd>')
  })
})
