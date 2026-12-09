import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import type { CodingAction, CodingQuery, DshRevertRequest } from '@mcustudio/desktop-protocol'
import ts from 'typescript6'
import { describe, expect, it } from 'vitest'
import type { McuDesktopApi } from '../renderer/src/api.js'
import type { AccountApi } from '../src/account-contract.js'

const root = resolve(import.meta.dirname, '../../..')
const desktop = resolve(root, 'apps/desktop')

function browserWindowPreloadEntry(): string {
  const sourcePath = resolve(desktop, 'src/main.ts')
  const source = ts.createSourceFile(sourcePath, readFileSync(sourcePath, 'utf8'), ts.ScriptTarget.Latest)
  const property = (object: ts.Expression | undefined, key: string): ts.Expression | undefined =>
    object !== undefined && ts.isObjectLiteralExpression(object)
      ? object.properties.find((item): item is ts.PropertyAssignment =>
        ts.isPropertyAssignment(item) && ts.isIdentifier(item.name) && item.name.text === key)?.initializer
      : undefined
  const findPreload = (node: ts.Node): string | undefined => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'BrowserWindow') {
      const preload = property(property(node.arguments?.[0], 'webPreferences'), 'preload')
      if (preload !== undefined && ts.isCallExpression(preload) && ts.isIdentifier(preload.expression)
        && preload.expression.text === 'join') {
        const [base, name] = preload.arguments
        if (base !== undefined && ts.isIdentifier(base) && base.text === 'here'
          && name !== undefined && ts.isStringLiteral(name)) return name.text
      }
      throw new Error('Expected BrowserWindow preload to resolve relative to the runtime Main entry')
    }
    return ts.forEachChild(node, findPreload)
  }
  const name = findPreload(source)
  if (name === undefined) throw new Error('BrowserWindow preload entry not found')
  return resolve(desktop, 'lib', name)
}

function codeAfterTypeScriptEmit(preloadEntry: string, bundle: string): string {
  const configPath = resolve(desktop, 'tsconfig.json')
  const { config, error } = ts.readConfigFile(configPath, ts.sys.readFile)
  if (error !== undefined) throw new Error(ts.flattenDiagnosticMessageText(error.messageText, '\n'))
  const project = ts.parseJsonConfigFileContent(config, ts.sys, desktop, undefined, configPath)
  if (project.errors.length > 0) throw new Error(ts.formatDiagnosticsWithColorAndContext(project.errors, {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => desktop,
    getNewLine: () => '\n',
  }))
  if (project.options.noEmit === true) return bundle
  // Replay any overwrite at the app's entry path in memory; the test must
  // not run the emitting project build against the worktree.
  const source = project.fileNames.find((file) => ts
    .getOutputFileNames(project, file, !ts.sys.useCaseSensitiveFileNames)
    .some((output) => resolve(output) === preloadEntry))
  return source === undefined ? bundle : ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source,
    compilerOptions: project.options,
  }).outputText
}

describe('sandbox preload bundle', () => {
  it('loads both bridges after TypeScript emit using only the sandbox electron module', async () => {
    execFileSync(process.execPath, ['scripts/build-desktop-preload.mjs'], { cwd: root })
    const preloadEntry = browserWindowPreloadEntry()
    const code = codeAfterTypeScriptEmit(preloadEntry, readFileSync(preloadEntry, 'utf8'))
    for (const dsh of [false, true]) {
      const bridges: Record<string, Record<string, unknown>> = {}
      const requests: unknown[][] = []
      const syncRequests: string[] = []
      const removedSelections: string[] = []
      let selection = dsh ? JSON.stringify({ sessionId: 'ws-stale:session-stale' }) : null
      const netlist = new File([], 'START V2.NET')
      const netlistPath = String.raw`D:\Puya boards\START V2.NET`
      const ipcRenderer = Object.assign(new EventEmitter(), {
        sendSync: (channel: string) => {
          syncRequests.push(channel)
          return channel === 'desktop:dsh-validate-selection' ? false : undefined
        },
        invoke: (...args: unknown[]) => { requests.push(args); return Promise.resolve() },
      })
      const sandbox = {
        require: (id: string) => {
          if (id !== 'electron') throw new Error(`sandbox forbids ${id}`)
          return { contextBridge: { exposeInMainWorld: (name: string, value: Record<string, unknown>) => { bridges[name] = value } },
            ipcRenderer, webUtils: { getPathForFile: (file: File) => file === netlist ? netlistPath : '' } }
        },
        process: { argv: dsh ? ['--local-dsh-host', '--mcu-studio-shell'] : [], platform: 'linux', isMainFrame: true },
        location: { protocol: 'dsh-local:', host: 'app' },
        window: { localStorage: {
          getItem: () => selection,
          setItem: (_key: string, value: string) => { selection = value },
          removeItem: (key: string) => { removedSelections.push(key); selection = null },
        } },
        console, module: { exports: {} }, exports: {},
      }
      runInNewContext(code, sandbox, preloadEntry)
      const bridge = bridges[dsh ? 'localDshHost' : 'mcuDesktop']!
      expect(bridge).not.toHaveProperty('require')
      expect(bridge).not.toHaveProperty('invoke')
      await (bridge['getView'] as () => Promise<unknown>)()
      expect(requests).toEqual([['desktop:get-view']])
      if (!dsh) continue
      expect(syncRequests).toContain('desktop:dsh-validate-selection')
      expect(removedSelections).toEqual(['dsh.sessions.current'])

      const paste = bridge['boardNetlistPasteText'] as (text: string, file: File) => string | undefined
      expect(paste('', netlist)).toBe(netlistPath)
      const quotedPath = `"${netlistPath}"`
      expect(paste(quotedPath, netlist)).toBe(quotedPath)
      expect(paste('', new File([], 'virtual.NET'))).toBeUndefined()
      expect(paste(quotedPath, new File([], 'photo.png'))).toBeUndefined()
      expect(paste('some other text', netlist)).toBeUndefined()

      const context = { hostInstanceId: 'host', workspaceId: 'workspace', sessionId: 'session' }
      const transitions: (string | undefined)[] = []
      const onTransition = bridge['onWorkspaceFileTransition'] as (listener: (workspaceId: string | undefined) => void) => () => void
      const unsubscribe = onTransition(workspaceId => transitions.push(workspaceId))
      ipcRenderer.emit('desktop:dsh-workspace-file-transition', {}, context.workspaceId)
      ipcRenderer.emit('desktop:dsh-workspace-file-transition', {}, undefined)
      unsubscribe()
      ipcRenderer.emit('desktop:dsh-workspace-file-transition', {}, 'ignored')
      expect(transitions).toEqual([context.workspaceId, undefined])
      const acknowledgement = { kind: 'acknowledgeQueueRecovery', context, recoveryId: 'recovery', revision: 3 } satisfies CodingAction
      const answer = { kind: 'answerQuestion', context, questionId: 'question', turnId: 'turn', callId: 'call', revision: 2,
        answers: [{ id: 'choice', selected: ['first'] }] } satisfies CodingAction
      const reference = { kind: 'resolveReferences', context, references: [{ workspaceId: 'archive', sessionId: 'previous' }] } satisfies CodingQuery
      const revert = { context, revision: 'changes-revision' } satisfies DshRevertRequest
      await (bridge['codingAction'] as (action: CodingAction) => Promise<unknown>)(acknowledgement)
      await (bridge['codingAction'] as (action: CodingAction) => Promise<unknown>)(answer)
      await (bridge['codingQuery'] as (query: CodingQuery) => Promise<unknown>)(reference)
      await (bridge['codingChanges'] as () => Promise<unknown>)()
      await (bridge['revertChanges'] as (request: DshRevertRequest) => Promise<unknown>)(revert)
      await (bridge['settingsDocument'] as (request: { op: 'open' }) => Promise<unknown>)({ op: 'open' })
      await (bridge['account'] as AccountApi).state()
      expect(requests.slice(1)).toEqual([
        ['desktop:coding-action', acknowledgement],
        ['desktop:coding-action', answer],
        ['desktop:dsh-coding-query', reference],
        ['desktop:dsh-coding-changes'],
        ['desktop:dsh-revert-changes', revert],
        ['desktop:dsh-settings-document', { op: 'open' }],
        ['desktop:account-state'],
      ])

      expect(Object.keys(bridges['mcuDesktop']!)).toEqual(['mcu'])
      const mcu = bridges['mcuDesktop']!['mcu'] as McuDesktopApi['mcu']
      expect(Object.keys(mcu).sort()).toEqual([
        'associateProjectKnowledge', 'boardImport', 'hardware', 'knowledge', 'knowledgeLibrary', 'knowledgeSkills', 'listFonts', 'onProjectConfigChanged', 'projectCreation',
        'projectGenerator', 'projectInfo', 'saveProjectDetails', 'setProjectHookEnabled', 'studioAssets', 'vendorSources', 'vendorWorkspace',
      ])
      await mcu.listFonts()
      expect(requests.at(-1)).toEqual(['desktop:list-fonts'])
      await mcu.projectInfo()
      await mcu.knowledgeSkills.list()
      await mcu.knowledgeLibrary.list()
      await mcu.knowledgeLibrary.installZip()
      await mcu.knowledgeLibrary.cancelInstall('library-preview')
      const offlineRegistration = { projectRoot: 'D:\\project', opId: 'registered-reference' }
      await mcu.knowledgeSkills.forgetOfflineProject(offlineRegistration)
      await mcu.hardware.views('workspace:session')
      await mcu.hardware.projectViews('D:\\project')
      expect(requests.slice(-8)).toEqual([
        ['desktop:project-info'], ['desktop:knowledge-skills-list'],
        ['desktop:knowledge-library-list'], ['desktop:knowledge-library-install-zip'],
        ['desktop:knowledge-library-cancel-install', 'library-preview'],
        ['desktop:knowledge-skills-forget-offline-project', offlineRegistration],
        ['desktop:hardware-views', { sessionId: 'workspace:session' }],
        ['desktop:hardware-project-views', { projectRoot: 'D:\\project' }],
      ])
      const association = {
        projectRoot: 'D:\\project', detailsRevision: null,
        target: { skillId: 'kb-mcu-puya-py32f072e', version: '1.0.0', contentFingerprint: 'sha256:fixture',
          part: 'PY32F072R1BT7-E', packageName: 'LQFP64' },
      }
      await mcu.associateProjectKnowledge(association)
      expect(requests.at(-1)).toEqual(['desktop:project-knowledge-associate', association])
      await mcu.studioAssets!.snapshot()
      expect(requests.at(-1)).toEqual(['desktop:studio-assets-snapshot'])
      await mcu.studioAssets!.installed()
      expect(requests.at(-1)).toEqual(['desktop:studio-assets-installed'])
      const template = { templateId: 'puya', version: '0.1.0', contentFingerprint: 'sha256:fixture' }
      await mcu.studioAssets!.removeTemplate(template)
      expect(requests.at(-1)).toEqual(['desktop:studio-assets-remove-template', template])
      expect(mcu.projectCreation).toBeDefined()
      const projectRoot = 'D:\\project'
      const boardContext = { projectRoot, detailsRevision: null }
      const draft = { ...boardContext, id: 'board-draft' }
      const review = {
        ...draft, componentRef: 'U18', target: null, boardName: 'START', boardRevision: 'V2', scopeConfirmed: false, confirm: false as const,
      }
      const confirm = { ...review, confirm: true as const, previewToken: 'fixture-preview' }
      await mcu.boardImport!.pick(boardContext)
      await mcu.boardImport!.setReport({ ...draft, remove: false })
      await mcu.boardImport!.review(review)
      await mcu.boardImport!.review(confirm)
      await mcu.boardImport!.discard({ projectRoot, id: draft.id })
      expect(requests.slice(-5)).toEqual([
        ['desktop:board-import-pick', boardContext],
        ['desktop:board-import-report', { ...draft, remove: false }],
        ['desktop:board-import-review', review],
        ['desktop:board-import-review', confirm],
        ['desktop:board-import-discard', { projectRoot, id: draft.id }],
      ])
      expect(Object.keys(mcu.projectCreation!)).toEqual(['preview', 'create', 'cancelPreview', 'readReceipt'])
      await mcu.projectCreation!.readReceipt(projectRoot)
      expect(requests.at(-1)).toEqual(['desktop:project-creation-receipt', { projectRoot }])
      const vendor = { vendorId: 'example', name: '示例厂商', parentDirectory: projectRoot }
      await mcu.vendorWorkspace!.pickParent()
      await mcu.vendorWorkspace!.create(vendor)
      expect(requests.slice(-2)).toEqual([['desktop:vendor-workspace-pick-parent'], ['desktop:vendor-workspace-create', vendor]])
    }
  })
})
