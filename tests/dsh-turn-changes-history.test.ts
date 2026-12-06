import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import type { DesktopView } from '@mcustudio/desktop-protocol'
import { createTurnChangesFetch } from '../apps/desktop/renderer/src/adapters/desktop-client/turn-changes-fetch.js'

const vendor = resolve('vendor/dsh-frontend')
const source = resolve(vendor, 'source')
const client = resolve(source, 'packages/client/ui-deliverables/src/client')
const desktopRequire = createRequire(resolve('apps/desktop/package.json'))
const { createElement } = desktopRequire('react')
const { renderToStaticMarkup } = desktopRequire('react-dom/server')
const { turnChangesHistoryOverlay } = await import(pathToFileURL(resolve(vendor, 'turn-changes-history.mjs')).href) as {
  turnChangesHistoryOverlay: { targets: string[]; apply(file: string, source: string): string }
}

const bundled = await build({
  stdin: {
    resolveDir: client,
    contents: [
      "export { ChangesSummaryStore } from './changes-summary.ts'",
      "export { ChangesDiffStore } from './changes-diff.ts'",
      "export { ReviewTab } from './ReviewTab.tsx'",
      "export { FileDiff } from './FileDiff.tsx'",
      "export { Deliverables } from './Deliverables.tsx'",
      "export { zh, en } from './locales.ts'",
    ].join('\n'),
  },
  bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', write: false,
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/*'],
  plugins: [{
    name: 'dsh-turn-changes-history',
    setup(builder) {
      builder.onLoad({ filter: /\.css$/ }, () => ({ contents: 'export default {}' }))
      builder.onLoad({ filter: /\.[jt]sx?$/ }, ({ path }) => {
        const file = relative(source, path).replaceAll('\\', '/')
        if (!turnChangesHistoryOverlay.targets.includes(file)) return undefined
        return { contents: turnChangesHistoryOverlay.apply(file, readFileSync(path, 'utf8').replaceAll('\r\n', '\n')),
          loader: path.endsWith('.tsx') ? 'tsx' : 'ts', resolveDir: dirname(path) }
      })
    },
  }],
})

type TestStore = {
  load(session: string, seq: number, index?: number): Promise<void>
  state: { getSnapshot(): Record<string, unknown> }
}

function loadConsumers(fetch: (url: string) => Promise<Response | undefined>) {
  const ui = new Proxy({}, { get: () => ({ children }: { children: unknown }) => children ?? null })
  function testRequire(module: string) {
    if (module === '@deepseek-ai/dsh-client-store') return {
      createSnapshotStore(initial: Record<string, unknown>) {
        let state = initial
        return { getSnapshot: () => state, update: (update: (state: Record<string, unknown>) => void) => update(state),
          set: (next: Record<string, unknown>) => { state = next } }
      },
    }
    if (module === '@deepseek-ai/dsh-client-ui-primitives') return ui
    if (module.startsWith('@deepseek-ai/')) return {}
    return desktopRequire(module)
  }
  const context = { module: { exports: {} }, require: testRequire, fetch, URLSearchParams, AbortController, AbortSignal }
  runInNewContext(bundled.outputFiles[0]!.text, context)
  return context.module.exports as {
    ChangesSummaryStore: new () => TestStore; ChangesDiffStore: new () => TestStore
    Deliverables: unknown; ReviewTab: unknown; FileDiff: unknown
    zh: Record<string, string>; en: Record<string, string>
  }
}

it.each([
  ['snapshot-missing', '该轮快照已清理或缺失。', 'The turn snapshot was removed or is missing.'],
  ['snapshot-corrupt', '该轮快照已损坏，无法读取。', 'The turn snapshot is damaged and cannot be read.'],
  ['write-failed', '该轮快照保存失败。', 'The turn snapshot could not be saved.'],
] as const)('displays %s in the actual DSH change card and sidebar review', async (reason, chinese, english) => {
  const view = { connection: 'connected', hostInstanceId: 'h', snapshot: { coding: { workspaceId: 'w', sessionId: 's' } } } as DesktopView
  const unavailable = { kind: 'unavailable', reason } as const
  const fetch = createTurnChangesFetch({ getView: async () => view, codingTurnChangesSummary: async () => unavailable,
    codingTurnChangesDiff: async () => ({ kind: 'unavailable', reason: 'storage-limit' }) })
  const { ChangesSummaryStore, ChangesDiffStore, Deliverables, ReviewTab, FileDiff, zh, en } = loadConsumers(fetch)
  const summary = new ChangesSummaryStore()
  const diffs = new ChangesDiffStore()
  await summary.load('w:s', 5)
  await diffs.load('w:s', 5, 0)
  const using = (snapshot: unknown) => (selector: (value: unknown) => unknown) => selector(snapshot)
  const props = {
    matched: { changes: { seq: 5 }, presented: [] }, sessionId: 'w:s', useShowCodeDiff: using(true),
    useContextMenu: () => ({}), useSessions: using({ byId: {} }), usePresentedOpen: using({}), usePresentedHost: using(null),
    useChangesSummary: using(summary.state.getSnapshot()), useChangesDiff: using({}),
    useStore: using({ byTab: {} }), useTabInfo: () => ({ tab: { contentId: 'dsh-resource://changes-review/session/w%3As/5/1', navigation: {} } }),
  }
  expect(renderToStaticMarkup(createElement(Deliverables, { ...props, t: (key: string) => zh[key] }))).toContain(chinese)
  expect(renderToStaticMarkup(createElement(ReviewTab, { ...props, t: (key: string) => en[key] }))).toContain(english)
  const diff = Object.values(diffs.state.getSnapshot())[0]
  expect(renderToStaticMarkup(createElement(FileDiff, { state: diff, t: (key: string) => zh[key] })))
    .toContain('该文件的对比超出该轮的保存上限。')
})
