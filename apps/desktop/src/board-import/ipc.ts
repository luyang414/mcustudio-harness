import { randomUUID } from 'node:crypto'
import { boardDigest, loadBoardNetlist, loadBoardReport, type BoardNetlistSource, type BoardReportSource } from '@agent-desktop/board'
import type { KnowledgeSkillStore } from '@agent-desktop/desktop-host/knowledge'
import type { ProjectBuildTarget } from '../project-details.js'
import { emptyBoardImportFields, reviewBoardImport, suggestBoardComponent } from './preview.js'
import type { BoardImportContext, BoardImportDraft } from './preview-contract.js'
import { saveBoardImport } from './save.js'

type InvokeEvent = Electron.IpcMainInvokeEvent
type BoardImportIpc = Pick<Electron.IpcMain, 'handle'>

interface BoardImportDependencies {
  readonly projectRoot: (event: InvokeEvent) => string | undefined
  readonly isFrame: (event: InvokeEvent) => boolean
  readonly canSave: (event: InvokeEvent) => boolean
  readonly pick: (event: InvokeEvent, options: Electron.OpenDialogOptions) => Promise<string | null>
  readonly store: () => KnowledgeSkillStore
  readonly sessionSource?: (event: InvokeEvent, context: unknown, id: unknown, projectRoot: string) => Promise<{
    source: BoardNetlistSource
    isCurrent: () => boolean
  }>
}

export function registerBoardImportIpc(ipc: BoardImportIpc, deps: BoardImportDependencies): void {
  type BoardDraft = {
    id: string
    projectRoot: string
    source: BoardNetlistSource
    report?: BoardReportSource
    isCurrent?: () => boolean
  }
  const boardDrafts = new WeakMap<Electron.WebContents, BoardDraft>()
  const boardPickers = new WeakSet<Electron.WebContents>()
  const boardContext = (event: Electron.IpcMainInvokeEvent, input: Record<string, unknown>): BoardImportContext => {
    const projectRoot = deps.projectRoot(event)
    if (projectRoot === undefined || input['projectRoot'] !== projectRoot) throw new Error('板卡预览所属工程已切换。')
    const revision = input['detailsRevision']
    if (revision !== null && (typeof revision !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(revision))) {
      throw new Error('工程配置版本无效，请重新读取。')
    }
    return { projectRoot, detailsRevision: revision }
  }
  const boardDraftView = (draft: BoardDraft, ctx: BoardImportContext): BoardImportDraft => {
    const review = reviewBoardImport(draft.source, draft.report, { ...ctx, ...emptyBoardImportFields }, deps.store())
    const components = draft.source.netlist.components
    const suggestedComponentRef = suggestBoardComponent(components, review.hardware)
    return {
      id: draft.id, projectRoot: draft.projectRoot, fileName: draft.source.fileName, sha256: draft.source.sha256,
      components, netCount: draft.source.netlist.nets.length,
      ...(suggestedComponentRef === undefined ? {} : { suggestedComponentRef }),
      report: draft.report === undefined ? null : { fileName: draft.report.fileName, scope: draft.report.scope },
      review,
    }
  }
  const boardInput = (raw: unknown): Record<string, unknown> => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('板卡预览请求无效。')
    return raw as Record<string, unknown>
  }
  const requireBoardDraft = (event: Electron.IpcMainInvokeEvent, id: unknown, projectRoot: string): BoardDraft => {
    const draft = boardDrafts.get(event.sender)
    if (draft === undefined || draft.id !== id || draft.projectRoot !== projectRoot || draft.isCurrent?.() === false) {
      throw new Error('板卡预览已失效，请重新打开当前网表。')
    }
    return draft
  }
  const pickBoardFile = async <T>(
    event: Electron.IpcMainInvokeEvent, ctx: BoardImportContext, options: Electron.OpenDialogOptions,
    load: (path: string) => Promise<T>,
  ): Promise<T | null> => {
    if (boardPickers.has(event.sender)) throw new Error('板卡文件选择器不可用。')
    boardPickers.add(event.sender)
    try {
      const result = await deps.pick(event, options)
      if (result === null) return null
      boardContext(event, { ...ctx })
      const source = await load(result)
      boardContext(event, { ...ctx })
      return source
    } finally {
      boardPickers.delete(event.sender)
    }
  }
  ipc.handle('desktop:board-import-pick', async (event, raw: unknown) => {
    const ctx = boardContext(event, boardInput(raw))
    const source = await pickBoardFile(event, ctx, {
      title: '选择 Altium Protel2 网表', properties: ['openFile'], filters: [{ name: 'Protel2 网表', extensions: ['net'] }],
    }, loadBoardNetlist)
    if (source === null) return null
    boardContext(event, { ...ctx })
    const previous = boardDrafts.get(event.sender)
    const report = previous?.projectRoot === ctx.projectRoot && previous.source.sha256 === source.sha256
      && previous.report?.scope === 'document' ? previous.report : undefined
    const draft: BoardDraft = { id: randomUUID(), projectRoot: ctx.projectRoot, source, ...(report === undefined ? {} : { report }) }
    const view = boardDraftView(draft, ctx)
    boardDrafts.set(event.sender, draft)
    return view
  })
  ipc.handle('desktop:board-import-session', async (event, raw: unknown) => {
    const input = boardInput(raw)
    const ctx = boardContext(event, input)
    if (deps.sessionSource === undefined || boardPickers.has(event.sender)) throw new Error('会话网表预览不可用。')
    boardPickers.add(event.sender)
    try {
      const { source, isCurrent } = await deps.sessionSource(event, input['context'], input['id'], ctx.projectRoot)
      boardContext(event, { ...ctx })
      if (!isCurrent()) throw new Error('会话或网表预览已切换。')
      const previous = boardDrafts.get(event.sender)
      const report = previous?.projectRoot === ctx.projectRoot && previous.source.sha256 === source.sha256
        && previous.report?.scope === 'document' ? previous.report : undefined
      const draft = { id: randomUUID(), projectRoot: ctx.projectRoot, source, isCurrent, ...(report === undefined ? {} : { report }) }
      const view = boardDraftView(draft, ctx)
      boardDrafts.set(event.sender, draft)
      return view
    } finally {
      boardPickers.delete(event.sender)
    }
  })
  ipc.handle('desktop:board-import-report', async (event, raw: unknown) => {
    const input = boardInput(raw)
    const ctx = boardContext(event, input)
    const draft = requireBoardDraft(event, input['id'], ctx.projectRoot)
    if (draft.report?.scope === 'document') throw new Error('这份网表有单页导出记录，请重新选择整工程网表。')
    if (typeof input['remove'] !== 'boolean') throw new Error('板卡报告请求无效。')
    const { report: _previousReport, ...next } = draft
    if (input['remove']) {
      const view = boardDraftView(next, ctx)
      boardDrafts.set(event.sender, next)
      return view
    }
    const report = await pickBoardFile(event, ctx, {
      title: '选择同次导出的 Status Report.Txt', properties: ['openFile'], filters: [{ name: '导出报告', extensions: ['txt'] }],
    }, path => loadBoardReport(path, draft.source.fileName))
    if (report === null) return null
    boardContext(event, { ...ctx })
    if (requireBoardDraft(event, input['id'], ctx.projectRoot) !== draft) throw new Error('导出报告的预览已变更，请重试。')
    const updated = { ...next, report }
    const view = boardDraftView(updated, ctx)
    boardDrafts.set(event.sender, updated)
    return view
  })
  ipc.handle('desktop:board-import-review', (event, raw: unknown) => {
    const input = boardInput(raw)
    const ctx = boardContext(event, input)
    const draft = requireBoardDraft(event, input['id'], ctx.projectRoot)
    const { componentRef, target, boardName, boardRevision, scopeConfirmed, confirm } = input
    if (typeof componentRef !== 'string' || typeof boardName !== 'string' || typeof boardRevision !== 'string'
      || typeof scopeConfirmed !== 'boolean' || typeof confirm !== 'boolean'
      || target !== null && (typeof target !== 'object' || target === undefined
        || !('path' in target) || typeof target.path !== 'string'
        || !('toolchain' in target) || typeof target.toolchain !== 'string'
          || !('selector' in target) || target.selector !== null && typeof target.selector !== 'string'
          || 'part' in target && typeof target.part !== 'string')) {
      throw new Error('板卡预览字段无效。')
    }
    const fields = {
      ...ctx, componentRef, target: target as ProjectBuildTarget | null, boardName, boardRevision, scopeConfirmed,
    }
    const review = reviewBoardImport(draft.source, draft.report, fields, deps.store())
    if (confirm && !review.ready) throw new Error('板卡确认条件已变更，请重新核对。')
    if (!review.ready) return review
    const previewToken = boardDigest(JSON.stringify({
      id: draft.id, source: draft.source.sha256, report: draft.report?.sha256, fields,
      target: review.selectedTarget, difference: review.difference, unavailable: review.previousSnapshotUnavailable,
    }))
    if (!confirm) return { ...review, previewToken }
    if (!deps.canSave(event)) throw new Error('当前工作区为只读，无法保存板卡。')
    if (input['previewToken'] !== previewToken) throw new Error('板卡预览已变更，请重新核对后保存。')
    const saved = saveBoardImport(draft.source, draft.report, fields, review)
    boardDrafts.delete(event.sender)
    return { ...review, saved }
  })
  ipc.handle('desktop:board-import-discard', (event, raw: unknown) => {
    const { projectRoot, id } = boardInput(raw)
    if (!deps.isFrame(event)) return
    const draft = boardDrafts.get(event.sender)
    if (draft?.id === id && draft?.projectRoot === projectRoot) boardDrafts.delete(event.sender)
  })
}
