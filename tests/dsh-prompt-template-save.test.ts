import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { expect, it, vi } from 'vitest'

const vendor = resolve('vendor/dsh-frontend')
const source = resolve(vendor, 'source')
const client = resolve(source, 'packages/client/ui-chat/src/client/chat')
const desktopRequire = createRequire(resolve('apps/desktop/package.json'))
const { createElement } = desktopRequire('react')
const { renderToStaticMarkup } = desktopRequire('react-dom/server')
const { promptTemplateSaveOverlay } = await import(pathToFileURL(resolve(vendor, 'prompt-template-save.mjs')).href) as {
  promptTemplateSaveOverlay: { targets: string[]; apply(file: string, source: string): string }
}

async function bundleOverlay(contents: string) {
  const bundled = await build({
    stdin: { contents, resolveDir: client },
    bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', write: false,
    external: ['react', 'react-dom', 'react/jsx-runtime', '@deepseek-ai/*'],
    plugins: [{
      name: 'prompt-template-test',
      setup(builder) {
        builder.onLoad({ filter: /\.css$/ }, () => ({ contents: 'export default {}' }))
        builder.onLoad({ filter: /\.tsx$/ }, ({ path }) => {
          const file = relative(source, path).replaceAll('\\', '/')
          if (promptTemplateSaveOverlay.targets.includes(file)) return {
            contents: promptTemplateSaveOverlay.apply(file, readFileSync(path, 'utf8').replaceAll('\r\n', '\n')),
            loader: 'tsx', resolveDir: dirname(path),
          }
        })
      },
    }],
  })
  return bundled.outputFiles[0]!.text
}

it('renders the action inside DSH durable user-message chrome and excludes local submission echoes', async () => {
  const bundle = await bundleOverlay("export { UserMessageNodeView, PendingSubmissionBubble } from './MessageItem.tsx'")
  const mockPrimitives = new Proxy({
    useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
  }, { get: (value, name) => Reflect.get(value, name) ?? (({ children }: { children?: unknown }) => children ?? null) })
  const context = { module: { exports: {} }, localDshHost: { studioDesktop: true },
    __DSH_RECORD_CONTENT__: { subscribeContext: () => () => {}, visible: () => false,
      activeContext: (sessionId: string) => sessionId === 'w:active' ? 1 : undefined },
    require: (name: string) => name.startsWith('@deepseek-ai/') ? mockPrimitives : desktopRequire(name) }
  runInNewContext(bundle, context)
  const { UserMessageNodeView, PendingSubmissionBubble } = context.module.exports as Record<string, unknown>
  const props = { sessionId: 'w:active', cwd: 'C:/workspace', renderFactorySlot: () => null, renderSlotChain: () => null, loadImage: () => null, t: (key: string) => key }
  const user = (text: string, sessionId = props.sessionId) => renderToStaticMarkup(createElement(UserMessageNodeView,
    { ...props, sessionId, node: { kind: 'user', anchorSeq: 7, data: { content: [{ type: 'text', text }], source: null } } }))
  expect(user('review GPIO')).toContain('aria-label="保存为 Prompt 模板"')
  expect(user('')).not.toContain('保存为 Prompt 模板')
  expect(user('review GPIO', 'w:preview')).not.toContain('保存为 Prompt 模板')
  expect(user('head\n[… omitted …]\nend', 'w:preview')).not.toContain('保存为 Prompt 模板')
  expect(renderToStaticMarkup(createElement(PendingSubmissionBubble, {
    ...props, submission: { text: 'still sending', attachments: [], placement: 'queue', time: 1 },
  }))).not.toContain('保存为 Prompt 模板')
})

type TestNode = { type: unknown; props: Record<string, unknown> }
type Component = (props: Record<string, unknown>) => TestNode

function findNode(value: unknown, matches: (node: TestNode) => boolean): TestNode | undefined {
  if (Array.isArray(value)) return value.map(child => findNode(child, matches)).find(node => node !== undefined)
  if (typeof value !== 'object' || value === null || !('props' in value)) return undefined
  const node = value as TestNode
  return matches(node) ? node : findNode(node.props['children'], matches)
}

it('edits through DSH settings and opens a conversation dialog with the complete body', async () => {
  const editorPath = resolve('apps/desktop/renderer/src/mcu/PromptTemplateEditor.tsx').replaceAll('\\', '/')
  const settings = resolve(source, promptTemplateSaveOverlay.targets[1]!).replaceAll('\\', '/')
  const bundle = await bundleOverlay(`export { McuLocalSettings } from ${JSON.stringify(settings)}
    export { SaveMessagePromptTemplateAction, PromptTemplateEditor } from ${JSON.stringify(editorPath)}`)
  const revision = 'a'.repeat(64)
  const status = { workspaceId: 'w', projectDir: 'C:/workspace/.pi/prompts', globalDir: 'C:/workspace/agent/prompts',
    globalUnavailable: '全局模板目录位于当前工程内。',
    templates: [{ scope: 'project', name: 'review', body: 'old body', description: '', argumentHint: '', revision }] }
  const promptTemplates = vi.fn(async (_request: unknown) => status)
  const draftBody = 'Complete message\n$1'
  const userText = vi.fn(async () => draftBody)
  let activeContext = 7
  const host = { studioDesktop: true, promptTemplates }
  const effects: (() => void)[] = []
  let slots: unknown[] = [], cursor = 0
  const hooks = {
    useState(initial: unknown) {
      const i = cursor++, state = slots
      if (!(i in state)) state[i] = initial
      return [state[i], (value: unknown) => { state[i] = value }]
    },
    useRef: (initial: unknown) => (slots[cursor++] ??= { current: initial }),
    useEffect: (effect: () => void) => { effects.push(effect) },
    useLayoutEffect: () => {},
    useMemo: (compute: () => unknown) => compute(),
    useId: () => 'editor',
    useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
  }
  const context = { module: { exports: {} }, localDshHost: host, document: { body: {} }, Event,
    window: { localDshHost: host, dispatchEvent: vi.fn() },
    __DSH_RECORD_CONTENT__: { visible: () => true, userText, activeContext: () => activeContext },
    require: (name: string) => {
      if (name === 'react') return { ...desktopRequire(name), ...hooks }
      if (name === 'react-dom') return { createPortal: (child: unknown) => child }
      if (name.startsWith('@deepseek-ai/')) return new Proxy({}, { get: (_value, key) => String(key) })
      return desktopRequire(name)
    } }
  runInNewContext(bundle, context)
  const { McuLocalSettings, PromptTemplateEditor, SaveMessagePromptTemplateAction } = context.module.exports as {
    McuLocalSettings: Component; PromptTemplateEditor: Component; SaveMessagePromptTemplateAction: Component
  }
  const mounted = (component: Component) => {
    const state: unknown[] = []
    return (props: Record<string, unknown>) => {
      slots = state
      cursor = 0
      return component(props)
    }
  }
  const settingsView = mounted(McuLocalSettings)
  settingsView({ section: 'templates' })
  effects.shift()!()
  await vi.waitFor(() => {
    expect(findNode(settingsView({ section: 'templates' }), node => node.props['children'] === '编辑')).toBeDefined()
  })
  const settingsTree = settingsView({ section: 'templates' })
  const edit = findNode(settingsTree, node => node.props['children'] === '编辑')!
  const global = findNode(settingsTree, node => node.props['data-testid'] === 'mcu-prompt-scope-global')!
  expect(findNode(global, node => node.props['children'] === status.globalUnavailable)).toBeDefined()
  expect(findNode(global, node => node.props['children'] === '新建')?.props['disabled']).toBe(true)
  const editTemplate = edit.props['onClick'] as () => void
  editTemplate()
  const editor = findNode(settingsView({ section: 'templates' }), node => node.type === PromptTemplateEditor)!
  const form = mounted(PromptTemplateEditor)(editor.props)
  const submit = form.props['onSubmit'] as (event: { preventDefault(): void }) => void
  submit({ preventDefault() {} })
  await vi.waitFor(() => {
    expect(promptTemplates).toHaveBeenCalledWith(expect.objectContaining({ op: 'save', workspaceId: 'w', name: 'review',
      body: 'old body', replaceExisting: true, revision }))
    expect(findNode(settingsView({ section: 'templates' }), node => node.type === PromptTemplateEditor)).toBeUndefined()
  })
  effects.length = 0
  const action = mounted(SaveMessagePromptTemplateAction)
  const record = { anchorSeq: 8 }
  const props = { body: 'head\n[… omitted …]\nend', sessionId: 'w:s', workspaceRoot: 'C:/workspace', record, seq: 8 }
  const button = findNode(action(props), node => node.props['aria-label'] === '保存为 Prompt 模板')!
  const openDialog = button.props['onClick'] as () => void
  openDialog()
  const dialog = findNode(action(props), node => typeof node.type === 'function' && node.type.name === 'PromptTemplateDialog')!
  const renderDialog = mounted(dialog.type as Component)
  expect(renderDialog(dialog.props).type).toBe('dialog')
  effects.shift()!()
  await vi.waitFor(() => {
    const fields = findNode(renderDialog(dialog.props), node => node.type === PromptTemplateEditor)
    expect(fields?.props['initial']).toMatchObject({ body: draftBody, scope: 'project' })
  })
  expect(userText).toHaveBeenCalledExactlyOnceWith(record, 8, 'w:s', 7)
  expect(promptTemplates).toHaveBeenCalledWith({ op: 'list', expectedRoot: 'C:/workspace' })
  activeContext += 1
  expect(findNode(action(props), node => node.type === dialog.type)).toBeUndefined()
})

it('fails the DSH Prompt overlay build when the durable row registration anchor disappears', () => {
  const target = promptTemplateSaveOverlay.targets[0]!
  const raw = readFileSync(resolve(source, target), 'utf8').replaceAll('\r\n', '\n')
  expect(() => promptTemplateSaveOverlay.apply(target, raw.replace('time={data.time}', 'time={data.changedTime}')))
    .toThrow(/expected exactly one|expected once|overlay/i)
})
