import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import {
  creationBlocker,
  ProjectCreationDialog,
  ProjectCreationReceiptView,
  canCreateFromKnowledge,
  createFromForm,
  openCreatedProject,
  projectPathPreview,
  studioAssetParts,
  studioVendorName,
  templatesFor,
  visibleStudioAssets,
} from '../src/mcu/ProjectCreationDialog'
import { KnowledgePackagesPage } from '../src/mcu/KnowledgePackagesPage'
import { VendorWorkspaceDialog } from '../src/mcu/VendorWorkspaceDialog'
import { VendorSourcesDialog } from '../src/mcu/VendorSourcesDialog'
import type { VendorSourcesApi } from '../../src/vendor-sources/contract'
import type { ProjectCreationApi, ProjectCreationPreview, ProjectCreationReceipt, ProjectCreationRequest, StudioAssetRow } from '../../src/project-creation-ui'

it('displays the catalog vendor name and falls back to the vendor identifier', () => {
  expect(studioVendorName({ vendor: 'acme', vendorDisplayName: '示例厂商' })).toBe('示例厂商')
  expect(studioVendorName({ vendor: 'puya' })).toBe('puya')
})

it('shows a vendor creation entry with a generic form and requires a target before submitting', () => {
  const api = { pickParent: async () => null, create: async () => { throw new Error('unexpected creation') } }
  vi.stubGlobal('window', { mcuDesktop: { mcu: { vendorWorkspace: api } } })
  try {
    const html = renderToStaticMarkup(<KnowledgePackagesPage returnToSession={() => {}} openVendorWorkspace={async () => {}} assets={[]} />)
    expect(html).toContain('新建厂商仓')
    const dialog = renderToStaticMarkup(<VendorWorkspaceDialog api={api} onClose={() => {}} onOpen={async () => {}} />)
    for (const label of ['厂商显示名', '厂商 ID', '父目录']) expect(dialog).toContain(label)
    expect(dialog).toMatch(/type="submit"[^>]*disabled[^>]*>创建并打开会话/u)
    expect(dialog).not.toMatch(/普冉|F040/u)
  } finally { vi.unstubAllGlobals() }
})

const knowledge: StudioAssetRow = {
  assetId: 'kb-mcu-puya-py32f072e', skillId: 'kb-mcu-puya-py32f072e', kind: 'knowledge', version: '0.1.23',
  title: 'PY32F072E 知识包', vendor: 'puya', vendorDisplayName: '普冉', contentFingerprint: 'sha256:kb', distribution: 'local_only', license: 'Vendor terms',
  tags: ['mcu'], target: { vendor: 'puya', series: 'PY32F072E', parts: ['PY32F072R1BT7-E'] },
  contents: { documents: [{ kind: 'datasheet', title: '数据手册', version: '1.2' }], sdk: { version: '1.1.2', root: 'sdk' }, devicePacks: [] },
  installed: true,
}
const template: StudioAssetRow = {
  assetId: 'puya', kind: 'project-template', version: '0.1.0', title: '普冉模板', vendor: 'puya',
  contentFingerprint: 'sha256:template', distribution: 'distributable', templateKind: 'starter', tags: ['mcu'],
  supports: [{ series: 'PY32F072E', part: 'PY32F072R1BT7-E', packageName: 'LQFP64', library: 'HAL', toolchain: 'MDK-ARM', sdkVersion: '1.1.2', devicePack: 'Puya.PY32F0xx_DFP.1.2.6' }],
}
const receipt: ProjectCreationReceipt = {
  projectRoot: 'D:/work/demo', template: { templateId: 'puya', version: '0.1.0', contentFingerprint: 'sha256:template', skillName: 'mcu-project-puya' },
  knowledge: { skillId: knowledge.skillId!, version: knowledge.version, contentFingerprint: knowledge.contentFingerprint, title: knowledge.title,
    ...(knowledge.license === undefined ? {} : { license: knowledge.license }), distribution: knowledge.distribution },
  sdk: { version: '1.1.2', root: 'D:/pref/knowledge/sdk' }, part: 'PY32F072R1BT7-E', package: 'LQFP64', library: 'HAL', toolchain: 'MDK-ARM',
  planHash: `sha256:${'a'.repeat(64)}`, files: ['Core/main.c'], warnings: ['fixture'], createdAt: '2026-12-01T00:00:00.000Z',
}

describe('新建工程 UI', () => {
  it('按类型/安装状态筛选并从条目生成预填', () => {
    expect(visibleStudioAssets([knowledge, template], 'puya', 'all', false)).toHaveLength(2)
    expect(visibleStudioAssets([knowledge, template], '', 'project-template', false)).toEqual([template])
    expect(visibleStudioAssets([knowledge, template], '', 'knowledge', true)).toEqual([knowledge])
    expect(studioAssetParts(knowledge)).toEqual(['PY32F072R1BT7-E'])
    expect(templatesFor([knowledge, template], knowledge, 'PY32F072R1BT7-E')).toEqual([template])
    expect(canCreateFromKnowledge([knowledge, template], knowledge)).toBe(true)
    expect(canCreateFromKnowledge([knowledge, template], template)).toBe(false)
    expect(canCreateFromKnowledge([knowledge], knowledge)).toBe(false)
    expect(canCreateFromKnowledge([knowledge, template], { ...knowledge, category: 'temperature-sensor' })).toBe(false)
    expect(canCreateFromKnowledge([knowledge, template], { ...knowledge, localOnly: true })).toBe(false)
    expect(canCreateFromKnowledge([knowledge, template], { ...knowledge, conflict: true })).toBe(false)
  })

  it('知识库按基础版本折叠目录修订，只保留最新修订', () => {
  vi.stubGlobal('window', {})
  try {
    const older = { ...knowledge, installed: false, version: '0.1.23+1' }
    const latest = { ...knowledge, installed: false, version: '0.1.23+2' }
    const html = renderToStaticMarkup(<KnowledgePackagesPage returnToSession={() => {}} assets={[older, latest]} />)
    expect(html).toContain('0.1.23+2')
    expect(html).not.toContain('0.1.23+1')
  } finally {
    vi.unstubAllGlobals()
  }
})

it('厂商源管理器显示空态和添加入口', () => {
  const api = {
    list: async () => ({ sources: [], entries: [] }),
    suggestions: async () => [],
    pickDirectory: async () => null,
    add: async () => ({ sources: [], entries: [] }),
    update: async () => ({ sources: [], entries: [] }),
    remove: async () => ({ sources: [], entries: [] }),
    refresh: async () => ({ sources: [], entries: [] }),
  } satisfies VendorSourcesApi
  const html = renderToStaticMarkup(<VendorSourcesDialog api={api} onClose={() => {}} />)
  expect(html).toContain('厂商源管理')
  expect(html).toContain('添加厂商源')
})

  it('知识库只在可创建的芯片卡片显示创建工程入口', () => {
    vi.stubGlobal('window', {})
    try {
      const unsupported = { ...knowledge, assetId: 'unsupported', title: '其他 MCU',
        target: { ...knowledge.target, parts: ['PY32F072C1BT7-E'] } }
      const html = renderToStaticMarkup(<KnowledgePackagesPage returnToSession={() => {}}
        assets={[knowledge, template, unsupported]} projectCreation={{} as ProjectCreationApi} />)
      expect(html.match(/>创建工程<\/button>/gu)).toHaveLength(1)
      expect(html).toMatch(/<article[^>]*>(?:(?!<\/article>).)*普冉 PY32F072E 知识包(?:(?!<\/article>).)*>创建工程<\/button>/u)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('知识库条目把料号标为适用型号，次要信息默认折叠', () => {
    vi.stubGlobal('window', {})
    try {
      const html = renderToStaticMarkup(<KnowledgePackagesPage returnToSession={() => {}}
        assets={[knowledge]} />)
      expect(html).toContain('适用型号 PY32F072R1BT7-E')
      expect(html).not.toContain('系列 PY32F072E')
      expect(html).toContain('资料 · SDK · Pack')
      expect(html).not.toMatch(/<details[^>]*open/u)
      expect(html).toContain('Vendor terms')
      expect(html).not.toContain('>可获取<')
      expect(html).not.toContain('仅限本机使用')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('知识库折叠重复组合中的适用型号，仍能按任一型号搜索', () => {
    vi.stubGlobal('window', {})
    try {
      const parts = ['PY32F072R1BT7-E', 'PY32F072C1BT7-E', 'PY32F072C1BU7-E', 'PY32F072K3BU7-E']
      const support = template.supports![0]!
      const multi: StudioAssetRow = { ...template, supports: (['MDK-ARM', 'IAR'] as const).flatMap(toolchain =>
        parts.map(part => ({ ...support, toolchain, part }))) }
      const html = renderToStaticMarkup(<KnowledgePackagesPage returnToSession={() => {}} assets={[multi]} />)
      const details = html.match(/<details[^>]*><summary[^>]*>适用型号（4 个）<\/summary>.*?<\/details>/u)?.[0]
      expect(details).toBeDefined()
      expect(details).not.toMatch(/<details[^>]*\sopen[\s=>]/u)
      for (const part of parts) {
        expect(details).toContain(part)
        expect(html.split(part)).toHaveLength(2)
      }
      expect(visibleStudioAssets([multi], 'PY32F072K3BU7-E', 'all', false)).toEqual([multi])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('知识包和工程模板的已安装标识紧跟各自的标题', () => {
    vi.stubGlobal('window', {})
    try {
      const html = renderToStaticMarkup(<KnowledgePackagesPage returnToSession={() => {}}
        assets={[knowledge, { ...template, installed: true }, { ...template, version: '0.2.0' }]} />)
      expect(html).toMatch(/<h3>普冉 PY32F072E 知识包 <span[^>]*>0\.1\.23<\/span><\/h3><span[^>]*>已安装<\/span>/u)
      expect(html).toMatch(/<h3>普冉模板 <span[^>]*>0\.1\.0<\/span><\/h3><span[^>]*>已安装<\/span>/u)
      expect(html.match(/<span[^>]*>已安装<\/span>/gu)).toHaveLength(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('仅在已安装的工程模板版本显示卸载按钮', () => {
    vi.stubGlobal('window', { mcuDesktop: { mcu: { studioAssets: { removeTemplate: vi.fn() } } } })
    try {
      const html = renderToStaticMarkup(<KnowledgePackagesPage returnToSession={() => {}}
        assets={[{ ...template, installed: true }, { ...template, version: '0.2.0' }]} />)
      expect(html).toContain('aria-label="卸载 普冉模板 0.1.0"')
      expect(html).not.toContain('aria-label="卸载 普冉模板 0.2.0"')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('仅在已安装筛选中显示后台目录没有的本机版本', () => {
    const localTemplate: StudioAssetRow = { ...template, version: '0.1.1', installed: true, localOnly: true }
    const rows = [knowledge, template, localTemplate]

    expect(visibleStudioAssets(rows, '', 'all', false)).toEqual([knowledge, template])
    expect(visibleStudioAssets(rows, 'puya', 'project-template', false)).toEqual([template])
    expect(visibleStudioAssets(rows, '', 'all', true)).toEqual([knowledge, localTemplate])
  })

  it('在线目录尚无数据时展示本机快照，创建工程仍使用发布目录', () => {
    vi.stubGlobal('window', {})
    try {
      const localKnowledge = { ...knowledge, localOnly: true }
      const localTemplate = { ...template, localOnly: true, installed: true }
      const render = (assets: readonly StudioAssetRow[]) => renderToStaticMarkup(<KnowledgePackagesPage
        returnToSession={() => {}} assets={assets} projectCreation={{} as ProjectCreationApi} />)
      const snapshot = render([localKnowledge, localTemplate])
      expect(snapshot).toContain('普冉 PY32F072E 知识包')
      expect(snapshot).toContain('普冉模板')
      expect(snapshot).not.toContain('>创建工程</button>')
      expect(render([localKnowledge, template])).not.toContain('普冉 PY32F072E 知识包')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('渲染创建弹窗的字段、资源和参考模板标识', () => {
    const html = renderToStaticMarkup(<ProjectCreationDialog
      open assets={[knowledge, template]} prefill={{ knowledge }}
      api={undefined} onClose={() => {}} onCreated={async () => {}} />
    )
    expect(html).toContain('<dialog')
    expect(html).toContain('新建工程')
    expect(html).toContain('<details')
    expect(html).not.toContain('<details open')
    expect(html).toContain('含许可条款')
    expect(html).toContain('芯片')
    expect(html).toContain('保存位置')
    expect(html).toMatch(/>普冉<\/option>/u)
    expect(html).toContain('普冉 PY32F072E 知识包')
    expect(html).toContain('工程模板')
    expect(html).toContain('基础工程')
    expect(html).toMatch(/SDK<\/dt>(?:<!-- -->)?<dd>1\.1\.2/u)
    expect(html).toContain('创建后让助手编译一次')
    expect(html).toMatch(/type="checkbox"[^>]*checked=""\/>初始化 Git 仓库/u)
    expect(html).toMatch(/type="checkbox"[^>]*checked=""/u)
    expect(html).not.toContain('预览工程')
    expect(html).toMatch(/许可<\/dt>(?:<!-- -->)?<dd>Vendor terms/u)
    expect(html).toContain('Puya.PY32F0xx_DFP.1.2.6')
  })

  it('按知识包约束过滤模板组合并默认使用 MDK-ARM', () => {
    const source: StudioAssetRow = {
      ...knowledge, contents: { ...knowledge.contents!, sdk: {
        ...knowledge.contents!.sdk!, libraries: ['HAL'], toolchains: ['IAR', 'MDK-ARM'],
      } },
    }
    const mdk = template.supports![0]!
    const multi: StudioAssetRow = { ...template, supports: [
      { ...mdk, toolchain: 'IAR' }, { ...mdk, library: 'LL' }, { ...mdk, toolchain: 'EIDE' }, mdk,
    ] }
    const html = renderToStaticMarkup(<ProjectCreationDialog open assets={[source, multi]}
      onClose={() => {}} onCreated={async () => {}} />)
    expect(html).toContain('value="MDK-ARM" selected=""')
    expect(html).toContain('value="IAR"')
    expect(html).not.toContain('value="LL"')
    expect(html).not.toContain('value="EIDE"')
    expect(html).toContain('value="puya@0.1.0" selected=""')
  })

  it('只列出 MCU 并在可用组合中优先选择 MDK-ARM', () => {
    const sensor: StudioAssetRow = { ...knowledge, assetId: 'sensor', category: 'temperature-sensor', title: '温度传感器' }
    const support = template.supports![0]!
    const multi: StudioAssetRow = { ...template, supports: [
      { ...support, toolchain: 'IAR' }, { ...support, library: 'LL' },
    ] }
    const html = renderToStaticMarkup(<ProjectCreationDialog open assets={[sensor, knowledge, multi]}
      onClose={() => {}} onCreated={async () => {}} />)
    expect(html).toContain('value="LL" selected=""')
    expect(html).toContain('value="MDK-ARM" selected=""')
    expect(html).not.toContain('温度传感器')
    expect(visibleStudioAssets([sensor, knowledge], '', 'knowledge', false)).toEqual([knowledge])
  })

  it('保存位置和工程名称组成最终路径', () => {
    expect(projectPathPreview('C:\\', 'Demo')).toBe('C:\\Demo')
    expect(projectPathPreview('\\\\host\\share\\', 'Demo')).toBe('\\\\host\\share\\Demo')
    expect(projectPathPreview('/workspace/', 'demo')).toBe('/workspace/demo')
    expect(projectPathPreview('/workspace/', ' ')).toBe('')
  })

  it('同一组合有多个模板时等待选择，按钮不禁用', () => {
    const other: StudioAssetRow = { ...template, assetId: 'puya-example', templateKind: 'reference' }
    const html = renderToStaticMarkup(<ProjectCreationDialog open assets={[knowledge, template, other]}
      onClose={() => {}} onCreated={async () => {}} />)
    expect(html).toContain('请选择工程模板')
    expect(html).not.toMatch(/<button[^>]+disabled=""[^>]+aria-label="创建工程"/u)
  })

  it('同一模板覆盖多个料号时展示当前料号的配置', () => {
    const part = 'PY32F072C1BT7-E'
    const otherKnowledge = { ...knowledge, target: { ...knowledge.target, parts: [part, 'PY32F072R1BT7-E'] } }
    const multiPartTemplate: StudioAssetRow = { ...template, supports: [template.supports![0]!,
      { series: 'PY32F072E', part, packageName: 'LQFP48', library: 'HAL', toolchain: 'MDK-ARM', sdkVersion: '1.1.2' },
    ] }
    const html = renderToStaticMarkup(<ProjectCreationDialog open assets={[otherKnowledge, multiPartTemplate]}
      onClose={() => {}} onCreated={async () => {}} />)
    expect(html).toContain('普冉模板 0.1.0')
    expect(html).toMatch(/模板前置<\/dt>(?:<!-- -->)?<dd>按工具链检查/u)
  })

  it('缺项时按缺失顺序给出提示，齐全时返回 undefined', () => {
    const api = {} as ProjectCreationApi
    const support = template.supports![0]!
    const complete = { api, knowledge, template, support, projectPath: 'D:/work/demo' }
    expect(creationBlocker(complete)).toBeUndefined()
    expect(creationBlocker({ ...complete, api: undefined })).toContain('未提供新建工程接口')
    expect(creationBlocker({ ...complete, knowledge: undefined })).toContain('选择可用芯片')
    expect(creationBlocker({ ...complete, template: undefined })).toContain('选择工程模板')
    expect(creationBlocker({ ...complete, support: undefined })).toContain('库与工具链')
    expect(creationBlocker({ ...complete, projectPath: '' })).toContain('选择保存位置')
  })

  it('当前型号没有模板时提示原因，按钮不禁用', () => {
    const unsupported = { ...knowledge, target: { ...knowledge.target, parts: ['PY32F072C1BT7-E'] } }
    const html = renderToStaticMarkup(<ProjectCreationDialog open assets={[unsupported, template]}
      onClose={() => {}} onCreated={async () => {}} />)
    expect(html).toContain('当前型号没有可用的工程模板')
    expect(html).not.toMatch(/<button[^>]+disabled=""[^>]+aria-label="创建工程"/u)
  })

  it('保留旧版知识包时，新建工程选用含 SDK 信息的版本', () => {
    const { contents: _contents, ...legacy } = knowledge
    const current: StudioAssetRow = { ...knowledge, version: '0.1.24' }
    const html = renderToStaticMarkup(<ProjectCreationDialog open
      assets={[{ ...legacy, localOnly: true }, current, template]}
      onClose={() => {}} onCreated={async () => {}} />)
    expect(html).toContain(`value="${current.assetId}@0.1.24" selected=""`)
    expect(html).not.toContain(`value="${legacy.assetId}@0.1.23"`)
  })

  it('同一资源有多个发布版本时默认选最新版，并保留知识库条目的预填版本', () => {
    const newerKnowledge = { ...knowledge, version: '0.1.27' }
    const newerTemplate = { ...template, version: '0.2.1' }
    const assets = [knowledge, newerKnowledge, template, newerTemplate]
    const html = renderToStaticMarkup(<ProjectCreationDialog open assets={assets}
      onClose={() => {}} onCreated={async () => {}} />)
    expect(html).toContain(`value="${newerKnowledge.assetId}@0.1.27" selected=""`)
    expect(html).toContain(`value="${newerTemplate.assetId}@0.2.1" selected=""`)
    const prefilled = renderToStaticMarkup(<ProjectCreationDialog open assets={assets}
      prefill={{ knowledge }} onClose={() => {}} onCreated={async () => {}} />)
    expect(prefilled).toContain(`value="${knowledge.assetId}@0.1.23" selected=""`)
  })

  it('打开失败保留回执，只重试打开而不重新创建', async () => {
    let attempts = 0
    const open = async () => {
      attempts += 1
      if (attempts === 1) throw new Error('workspace busy')
    }
    const failed = await openCreatedProject(receipt, open)
    expect(failed.receipt).toBe(receipt)
    expect(failed.openError).toBe('workspace busy')
    const retried = await openCreatedProject(failed.receipt, open)
    expect(retried.receipt).toBe(receipt)
    expect(retried.openError).toBeUndefined()
    expect(attempts).toBe(2)

  })

  it('创建结束时出现新警告，先展示警告再打开已生成的工程', async () => {
    const open = vi.fn(async (_receipt: ProjectCreationReceipt) => {})
    const warning = '工程根 AGENTS.md 授权未登记：授权文件无法写入。'
    const created = await openCreatedProject(receipt, open, ['fixture', warning])

    expect(open).not.toHaveBeenCalled()
    expect(created.awaitingOpen).toBe(true)
    expect(created.receipt.warnings).toEqual(['fixture', warning])
    expect(renderToStaticMarkup(<ProjectCreationReceiptView receipt={created.receipt} />)).toContain(warning)

    const opened = await openCreatedProject(created.receipt, open)
    expect(open).toHaveBeenCalledExactlyOnceWith(created.receipt)
    expect(opened.awaitingOpen).toBeUndefined()
  })

  it('一次提交先预检再按同一预览 ID 创建，预检失败时停止', async () => {
    const request = { projectName: 'demo', buildAfterCreate: true } as ProjectCreationRequest
    const calls: string[] = []
    const api = {
      preview: async (input: ProjectCreationRequest) => {
        expect(input).toBe(request)
        calls.push('preview')
        return { status: 'ok', preview: { previewId: 'attempt' } as ProjectCreationPreview } as const
      },
      cancelPreview: vi.fn(async () => true),
      create: async (id: string) => {
        calls.push(id)
        return { status: 'ok', receipt, warnings: [] } as const
      },
    }
    await expect(createFromForm(api, request)).resolves.toMatchObject({ status: 'ok', receipt })
    expect(calls).toEqual(['preview', 'attempt'])
    const failure = { status: 'failed', stage: 'preview', message: '目标目录非空' } as const
    await expect(createFromForm({ ...api, preview: async () => failure }, request)).resolves.toBe(failure)
    expect(calls).toEqual(['preview', 'attempt'])
    expect(api.cancelPreview).not.toHaveBeenCalled()

    const busy = { status: 'target_busy', message: '目标正被使用' } as const
    await expect(createFromForm({ ...api, create: async () => busy }, request)).resolves.toBe(busy)
    expect(api.cancelPreview).toHaveBeenCalledExactlyOnceWith('attempt')
  })

  it('授权登记失败后从创建表单回执只重试同一个预览', async () => {
    const request = { projectName: 'demo' } as ProjectCreationRequest
    const warning = '工程根 AGENTS.md 授权未登记：授权文件无法写入。'
    const api = {
      preview: vi.fn(async () => ({ status: 'ok', preview: { previewId: 'confirmed' } as ProjectCreationPreview }) as const),
      cancelPreview: vi.fn(async () => true),
      create: vi.fn()
        .mockResolvedValueOnce({ status: 'ok', receipt, warnings: ['fixture', warning], canRetryProjectRules: true })
        .mockResolvedValueOnce({ status: 'ok', receipt, warnings: ['fixture'] }),
    }
    const created = await createFromForm(api, request)
    if (created.status !== 'ok') throw new Error(created.message)

    expect(created.retryProjectRules).toBeTypeOf('function')
    await expect(created.retryProjectRules?.()).resolves.toEqual({ status: 'ok', receipt, warnings: ['fixture'] })
    expect(api.preview).toHaveBeenCalledExactlyOnceWith(request)
    expect(api.create.mock.calls).toEqual([['confirmed'], ['confirmed']])
    expect(api.cancelPreview).not.toHaveBeenCalled()
  })

})
