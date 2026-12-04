import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'

const channels = [
  'desktop:studio-assets-catalog',
  'desktop:knowledge-library-list',
  'desktop:knowledge-library-catalog',
  'desktop:studio-assets-download',
  'desktop:studio-assets-snapshot',
  'desktop:studio-assets-installed',
] as const

function knowledgeLibraryIpc(trusted: boolean, dataMaintenance = false) {
  const source = ts.createSourceFile('main.ts', readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest)
  const statements: string[] = []
  function visit(node: ts.Node): void {
    if (ts.isVariableStatement(node) && node.declarationList.declarations.some(
      declaration => declaration.name.getText(source) === 'requireKnowledgeLibraryFrame',
    )) statements.push(node.getText(source))
    if (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
      && node.expression.expression.getText(source) === 'ipcMain.handle') {
      const [channel] = node.expression.arguments
      if (channel !== undefined && ts.isStringLiteral(channel) && channels.some(name => name === channel.text)) {
        statements.push(node.getText(source))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  const handlers = new Map<string, (event: object) => unknown>()
  const catalog = vi.fn(async () => [])
  const catalogSnapshot = vi.fn(() => [])
  const knowledgeSkillsView = vi.fn(() => ({ installed: [] }))
  const worker = new EventEmitter()
  const createWorker = vi.fn(function () { return worker })
  runInNewContext(ts.transpileModule(statements.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, {
    ipcMain: { handle: (name: string, handler: (event: object) => unknown) => handlers.set(name, handler) },
    isStudioFrame: () => trusted,
    acceptingOperations: true,
    switchingWorkspace: () => true,
    dataMaintenance,
    dataRestartPending: false,
    studioProjectRuntime: { catalog, catalogSnapshot },
    knowledgeSkillsView,
    catalogUrl: () => undefined,
    Worker: createWorker,
    join,
    here: 'desktop-lib',
    appPaths: { home: 'studio-data', knowledgeDir: 'studio-knowledge' },
  })
  return { invoke: async (channel: string) => handlers.get(channel)!({}), catalog, catalogSnapshot, knowledgeSkillsView, createWorker, worker }
}

it('工作区切换期间可读取全局知识库和在线目录，并继续拒绝下载预览', async () => {
  const ipc = knowledgeLibraryIpc(true)
  await expect(ipc.invoke(channels[4])).resolves.toEqual([])
  expect(ipc.catalog).not.toHaveBeenCalled()
  expect(ipc.catalogSnapshot).toHaveBeenCalledOnce()
  await expect(ipc.invoke(channels[0])).resolves.toEqual([])
  await expect(ipc.invoke(channels[1])).resolves.toEqual({ installed: [] })
  await expect(ipc.invoke(channels[2])).resolves.toEqual({ releases: [] })
  await expect(ipc.invoke(channels[3])).rejects.toThrow('当前无法修改知识库')
})

it('本机校验在 Worker 中独立完成，在线目录先返回', async () => {
  const ipc = knowledgeLibraryIpc(true)
  const installed = ipc.invoke(channels[5])
  await expect(ipc.invoke(channels[0])).resolves.toEqual([])
  expect(ipc.createWorker).toHaveBeenCalledOnce()
  const snapshot = { knowledge: [], templates: [] }
  ipc.worker.emit('message', snapshot)
  await expect(installed).resolves.toEqual(snapshot)
})

it('拒绝未经验证的窗口和数据维护期间的目录请求', async () => {
  const untrusted = knowledgeLibraryIpc(false)
  await expect(untrusted.invoke(channels[0])).rejects.toThrow('应用窗口不可用')
  await expect(untrusted.invoke(channels[4])).rejects.toThrow('应用窗口不可用')
  await expect(untrusted.invoke(channels[5])).rejects.toThrow('应用窗口不可用')
  expect(untrusted.catalog).not.toHaveBeenCalled()
  expect(untrusted.catalogSnapshot).not.toHaveBeenCalled()
  expect(untrusted.createWorker).not.toHaveBeenCalled()
  const maintenance = knowledgeLibraryIpc(true, true)
  await expect(maintenance.invoke(channels[1])).rejects.toThrow('当前无法读取知识库')
  await expect(maintenance.invoke(channels[4])).rejects.toThrow('当前无法读取知识库')
  await expect(maintenance.invoke(channels[5])).rejects.toThrow('当前无法读取知识库')
  expect(maintenance.knowledgeSkillsView).not.toHaveBeenCalled()
  expect(maintenance.catalogSnapshot).not.toHaveBeenCalled()
  expect(maintenance.createWorker).not.toHaveBeenCalled()
})
