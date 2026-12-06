import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { projectJournalMessages, type CodingMessageView } from '@mcustudio/desktop-protocol'

it('places validated files only in their closing DSH turn after live delivery and history replay', async () => {
  const vendor = resolve('vendor/dsh-frontend')
  const source = resolve(vendor, 'source')
  const client = resolve(source, 'packages/client')
  const manifest = JSON.parse(readFileSync(resolve(vendor, 'manifest.json'), 'utf8')) as { aliases: Record<string, string> }
  const load = async (name: string) => await import(pathToFileURL(resolve(vendor, name)).href) as Record<string, {
    targets: string[]; apply(file: string, body: string): string
  }>
  const { deliverableCardsOverlay: cards } = await load('deliverable-cards.mjs')
  const { turnChangesHistoryOverlay: changes } = await load('turn-changes-history.mjs')
  const declarations = [
    "import { ConversationNodeAssembler } from './ui-conversation/src/client/conversation/assembler.ts'",
    "import { turnTailDefinition } from './ui-chat/src/client/conversation-nodes/turn-tail.ts'",
    "import { assistantDefinition } from './ui-chat/src/client/conversation-nodes/assistant.ts'",
    "import { deliverablesDefinition } from './ui-deliverables/src/client/turn-deliverables.ts'",
    "export { DeliverablesTail } from './ui-deliverables/src/client/Deliverables.tsx'",
    "export { changesSummaryUrl } from './ui-deliverables/src/changes.ts'",
    "export { en } from './ui-deliverables/src/client/locales.ts'",
    "export { assertSessionWireEvent } from '../api/session-controller/src/client/session-wire-event.ts'",
    `export function makeAssembler() {
      const definitions = { entries: () => [deliverablesDefinition, assistantDefinition, turnTailDefinition], fallbackEntry: () => undefined }
      const assembly = new ConversationNodeAssembler(definitions, { entries: () => [{
        target: 'chat', create: () => ({
          replace: ({ nodes }) => nodes,
          apply: ({ upserts }) => upserts,
        }),
      }] })
      assembly.activateTarget('chat')
      return assembly
    }`,
  ]
  const bundled = await build({
    stdin: { resolveDir: client, contents: declarations.join('\n') },
    bundle: true, platform: 'node', format: 'cjs', jsx: 'automatic', write: false,
    external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
    plugins: [{ name: 'dsh-applied-overlays', setup(builder) {
      builder.onResolve({ filter: /^@deepseek-ai\// }, ({ path }) => {
        const target = manifest.aliases[path]
        return target === undefined ? undefined : { path: resolve(source, target) }
      })
      builder.onLoad({ filter: /\.css$/ }, () => ({ contents: 'export default {}' }))
      builder.onLoad({ filter: /\.[jt]sx?$/ }, ({ path }) => {
        const file = relative(source, path).replaceAll('\\', '/')
        const overlays = [changes, cards].filter(overlay => overlay?.targets.includes(file))
        if (!overlays.length) return undefined
        const body = overlays.reduce((contents, overlay) => overlay!.apply(file, contents), readFileSync(path, 'utf8').replaceAll('\r\n', '\n'))
        return { contents: body, loader: path.endsWith('.tsx') ? 'tsx' : 'ts', resolveDir: dirname(path) }
      })
    } }],
  })
  const desktopRequire = createRequire(resolve('apps/desktop/package.json'))
  const { createElement } = desktopRequire('react')
  const { renderToStaticMarkup } = desktopRequire('react-dom/server')
  const primitive = () => null
  const hoverCard = ({ anchor }: { anchor: unknown }) => anchor
  const context = { module: { exports: {} }, require: (name: string) => name === '@deepseek-ai/dsh-client-ui-primitives'
    ? { FileTypeIcon: primitive, HoverCard: hoverCard, fileExtension: (path: string) => path.split('.').at(-1) ?? '' }
    : desktopRequire(name), process, Buffer, AbortController, AbortSignal, setTimeout, clearTimeout, URL, URLSearchParams, TextEncoder, TextDecoder }
  runInNewContext(bundled.outputFiles[0]!.text, context)
  const { makeAssembler, assertSessionWireEvent, DeliverablesTail, changesSummaryUrl, en } = context.module.exports as {
    makeAssembler(): {
      append(record: unknown): void; replaceWindow(records: readonly unknown[], hasMore: boolean): void; flush(): void
      snapshot(name: string): readonly { kind: string; location: { turn: { turn: number } }; data: { closing: { finalNode: { messageId: string } } } }[]
    }
    assertSessionWireEvent(value: unknown): void; DeliverablesTail: unknown; en: Record<string, string>
    changesSummaryUrl(sessionId: string, seq: number): string
  }
  const message = (id: string, turnId: string, role: CodingMessageView['role'], blocks: CodingMessageView['blocks']): CodingMessageView =>
    ({ id, turnId, role, state: 'complete', timestamp: 1, blocks })
  const records = projectJournalMessages([
    message('first-user', 'turn-a', 'user', [{ id: 'a', type: 'text', text: 'First question' }]),
    message('first-reply', 'turn-a', 'assistant', [{ id: 'b', type: 'text', text: 'First reply' }]),
    message('second-user', 'turn-b', 'user', [{ id: 'c', type: 'text', text: 'Present outputs' }]),
    message('tool-request', 'turn-b', 'assistant', [{ id: 'd', type: 'tool-call', name: 'present', toolCallId: 'd-call',
      status: 'completed', args: '{"files":[{"path":"draft.md"}]}', result: 'Only selected outputs',
      presentedFiles: [{ path: 'reports/build.md' }, { path: 'reports/config.csv' }, { path: 'reports/architecture.svg' }] }]),
    message('second-reply', 'turn-b', 'assistant', [{ id: 'e', type: 'text', text: 'Reports are ready.' }]),
  ], undefined, { changesByTurnId: new Set(['turn-b']) })
  const changed = records.find(row => row.event.type === 'workspace/changes')!.event.seq
  const summary = { turn: 2, total: 1, added: 4, deleted: 1, files: [{ path: 'src/main.c', display: 'src/main.c', added: 4, deleted: 1 }] }
  const state = (value: unknown) => (select: (data: unknown) => unknown) => select(value)
  for (const mode of ['live', 'history']) {
    const assembler = makeAssembler()
    for (const row of records) assertSessionWireEvent(row.event)
    if (mode === 'history') assembler.replaceWindow(records, false)
    else for (const row of records) assembler.append(row)
    assembler.flush()
    const rows = assembler.snapshot('chat').filter(node => node.kind === 'turn-tail')
    expect(rows.map(row => [row.location.turn.turn, row.data.closing?.finalNode.messageId])).toEqual([[1, 'first-reply'], [2, 'second-reply']])
    const render = (turn: unknown) => renderToStaticMarkup(createElement(DeliverablesTail, {
      turn, sessionId: 'w:s', useShowCodeDiff: state(true), useSessions: state({ byId: {} }),
      useChangesSummary: state({ [changesSummaryUrl('w:s', changed)]: summary }),
      t: (key: string) => en[key],
    })) as string
    expect(render(rows[0]?.location.turn)).toBe('')
    const html = render(rows[1]?.location.turn)
    expect(html).toContain('data-changed-files')
    expect(html).toContain('src/main.c')
    expect(html).toContain('data-after-changes="true"')
    expect(html.indexOf('data-changed-files')).toBeLessThan(html.indexOf('data-presented-files-row'))
    expect(html).toContain('build.md')
    expect(html).toContain('config.csv')
    expect(html).toContain('architecture.svg')
    expect(html).toContain('Checking file…')
    expect(html).not.toContain('draft.md')
    expect(html).not.toContain('open-in-app')
  }
})
