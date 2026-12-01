import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  ProjectCreationDialog,
  ProjectCreationReceiptView,
  creationCanSubmit,
  creationPrefill,
  loadProjectCreationReceipt,
  openCreatedProject,
  studioAssetParts,
  templatesFor,
  visibleStudioAssets,
} from '../src/mcu/ProjectCreationDialog'
import { ProjectCreationReceiptAction, ProjectCreationReceiptPanel } from '../src/mcu/ProjectCreationReceiptPanel'
import type { ProjectCreationPreview, ProjectCreationReceipt, StudioAssetRow } from '../../src/project-creation-ui'

const knowledge: StudioAssetRow = {
  assetId: 'kb-mcu-puya-py32f072e', skillId: 'kb-mcu-puya-py32f072e', kind: 'knowledge', version: '0.1.23',
  title: 'PY32F072E 知识包', vendor: 'puya', contentFingerprint: 'sha256:kb', distribution: 'local_only', license: 'Vendor terms',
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
    expect(creationPrefill(knowledge)).toEqual({ knowledge })
    expect(creationPrefill(template)).toEqual({ template })
  })

  it('渲染创建弹窗的字段、资源和参考模板标识', () => {
    const html = renderToStaticMarkup(<ProjectCreationDialog
      open assets={[knowledge, template]} prefill={{ knowledge, template }}
      api={undefined} onClose={() => {}} onCreated={async () => {}} />
    )
    expect(html).toContain('role="dialog"')
    expect(html).toContain('新建工程')
    expect(html).toContain('器件知识')
    expect(html).toContain('工程模板')
    expect(html).toContain('基础工程')
    expect(html).toContain('SDK 1.1.2')
    expect(html).toContain('许可 Vendor terms')
    expect(html).toContain('Puya.PY32F0xx_DFP.1.2.6')
  })

  it('渲染可重读的创建回执', () => {
    const html = renderToStaticMarkup(<ProjectCreationReceiptView receipt={receipt} />)
    expect(html).toContain('工程已创建')
    expect(html).toContain('D:/work/demo')
    expect(html).toContain('Core/main.c')
    expect(html).toContain('fixture')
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
    const preview = {} as ProjectCreationPreview
    expect(creationCanSubmit(false, undefined)).toBe(false)
    expect(creationCanSubmit(true, preview)).toBe(false)
    expect(creationCanSubmit(false, preview)).toBe(true)
  })

  it('重开时从项目视图读取创建回执，接口缺失返回 null', async () => {
    const api = { readReceipt: async () => receipt }
    await expect(loadProjectCreationReceipt(api, receipt.projectRoot)).resolves.toEqual(receipt)
    await expect(loadProjectCreationReceipt(undefined, receipt.projectRoot)).resolves.toBeNull()
  })

  it('工程视图和会话顶部都能渲染同一份结构化回执', () => {
    const panel = renderToStaticMarkup(<ProjectCreationReceiptPanel projectRoot={receipt.projectRoot} receipt={receipt} />)
    const header = renderToStaticMarkup(<ProjectCreationReceiptAction workspaceRoot={receipt.projectRoot} receipt={receipt} />)
    expect(panel).toContain('工程已创建')
    expect(panel).toContain('D:/work/demo')
    expect(header).toContain('创建回执')
    expect(header).toContain('D:/work/demo')
    expect(header).toContain('Core/main.c')
  })
})
