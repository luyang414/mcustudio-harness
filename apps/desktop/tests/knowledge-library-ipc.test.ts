import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript6'
import { expect, it, vi } from 'vitest'

const channels = [
  'desktop:studio-assets-catalog',
  'desktop:studio-assets-snapshot',
  'desktop:studio-assets-installed',
  'desktop:knowledge-library-list',
  'desktop:knowledge-skills-list',
  'desktop:project-generator-import',
] as const
function knowledgeLibraryIpc(trusted: boolean, dataMaintenance = false, switching = true) {
  const source = ts.createSourceFile('main.ts', readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest)
  const statements: string[] = []
  function visit(node: ts.Node): void {
    if (ts.isVariableStatement(node) && node.declarationList.declarations.some(
      declaration => ['requireKnowledgeLibraryFrame', 'requireKnowledgeSkillFrame', 'knowledgeSkillsView'].includes(declaration.name.getText(source)),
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
  const knowledgeSkillStore = vi.fn(() => ({ list: () => [] }))
  const projectRoot = 'C:/window-project'
  const lock = { skills: [{ skillId: 'knowledge', version: '1', contentFingerprint: 'test' }], targets: [] }
  const readProjectKnowledgeLock = vi.fn(() => lock)
  const syncProjectKnowledgeReference = vi.fn(() => lock)
  const worker = new EventEmitter()
  const createWorker = vi.fn(function () { return worker })
  runInNewContext(ts.transpileModule(statements.join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, {
    ipcMain: { handle: (name: string, handler: (event: object) => unknown) => handlers.set(name, handler) },
    isStudioFrame: () => trusted,
    acceptingOperations: true,
    switchingWorkspace: () => switching,
    dataMaintenance,
    dataRestartPending: false,
    studioProjectRuntime: { catalog, catalogSnapshot },
    buildProjectForSender: () => trusted ? projectRoot : undefined,
    knowledgeSkillStore,
    readProjectKnowledgeLock,
    syncProjectKnowledgeReference,
    workspaceRealPath: (root: string) => root,
    offlineProjectKnowledgeReferences: () => [],
    Worker: createWorker,
    join,
    here: 'desktop-lib',
    appPaths: { home: 'studio-data', knowledgeDir: 'studio-knowledge' },
  })
  return { invoke: async (channel: string) => handlers.get(channel)!({}), catalog, catalogSnapshot,
    knowledgeSkillStore, readProjectKnowledgeLock, syncProjectKnowledgeReference, createWorker, worker }
}

it('工作区切换期间可读取全局知识库和在线目录，并继续拒绝项目修改', async () => {
  const ipc = knowledgeLibraryIpc(true)
  await expect(ipc.invoke('desktop:studio-assets-snapshot')).resolves.toEqual([])
  expect(ipc.catalog).not.toHaveBeenCalled()
  expect(ipc.catalogSnapshot).toHaveBeenCalledOnce()
  await expect(ipc.invoke('desktop:studio-assets-catalog')).resolves.toEqual([])
  await expect(ipc.invoke('desktop:knowledge-library-list')).resolves.toEqual({ installed: [], project: [], targets: [] })
  await expect(ipc.invoke('desktop:project-generator-import')).rejects.toThrow('当前无法修改项目知识库')
})

it('切换期间按窗口工程读取知识锁，且不执行引用写入或项目修改', async () => {
  const ipc = knowledgeLibraryIpc(true)
  await expect(ipc.invoke('desktop:knowledge-skills-list')).resolves.toMatchObject({
    project: [{ skillId: 'knowledge', version: '1', contentFingerprint: 'test' }],
  })
  expect(ipc.readProjectKnowledgeLock).toHaveBeenCalledExactlyOnceWith('C:/window-project')
  expect(ipc.syncProjectKnowledgeReference).not.toHaveBeenCalled()
  await expect(ipc.invoke('desktop:project-generator-import')).rejects.toThrow('当前无法修改项目知识库')

  const idle = knowledgeLibraryIpc(true, false, false)
  await expect(idle.invoke('desktop:knowledge-skills-list')).resolves.toMatchObject({ project: [{ skillId: 'knowledge' }] })
  expect(idle.syncProjectKnowledgeReference).toHaveBeenCalledWith(expect.anything(), 'C:/window-project')
})

it('本机校验在 Worker 中独立完成，在线目录先返回', async () => {
  const ipc = knowledgeLibraryIpc(true)
  const installed = ipc.invoke('desktop:studio-assets-installed')
  await expect(ipc.invoke('desktop:studio-assets-catalog')).resolves.toEqual([])
  expect(ipc.createWorker).toHaveBeenCalledOnce()
  const snapshot = { knowledge: [], templates: [] }
  ipc.worker.emit('message', snapshot)
  await expect(installed).resolves.toEqual(snapshot)
})

it('拒绝未经验证的窗口和数据维护期间的目录请求', async () => {
  const untrusted = knowledgeLibraryIpc(false)
  await expect(untrusted.invoke('desktop:studio-assets-catalog')).rejects.toThrow('应用窗口不可用')
  await expect(untrusted.invoke('desktop:studio-assets-snapshot')).rejects.toThrow('应用窗口不可用')
  await expect(untrusted.invoke('desktop:studio-assets-installed')).rejects.toThrow('应用窗口不可用')
  expect(untrusted.catalog).not.toHaveBeenCalled()
  expect(untrusted.catalogSnapshot).not.toHaveBeenCalled()
  expect(untrusted.createWorker).not.toHaveBeenCalled()
  const maintenance = knowledgeLibraryIpc(true, true)
  await expect(maintenance.invoke('desktop:knowledge-library-list')).rejects.toThrow('当前无法读取知识库')
  await expect(maintenance.invoke('desktop:studio-assets-snapshot')).rejects.toThrow('当前无法读取知识库')
  await expect(maintenance.invoke('desktop:studio-assets-installed')).rejects.toThrow('当前无法读取知识库')
  await expect(maintenance.invoke('desktop:knowledge-skills-list')).rejects.toThrow('当前无法读取项目知识库')
  await expect(untrusted.invoke('desktop:knowledge-skills-list')).rejects.toThrow('工程窗口不可用')
  expect(maintenance.knowledgeSkillStore).not.toHaveBeenCalled()
  expect(untrusted.knowledgeSkillStore).not.toHaveBeenCalled()
  expect(maintenance.catalogSnapshot).not.toHaveBeenCalled()
  expect(maintenance.createWorker).not.toHaveBeenCalled()
})
