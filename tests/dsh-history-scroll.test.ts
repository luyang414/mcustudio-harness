import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { expect, it, vi } from 'vitest'

const vendor = resolve('vendor/dsh-frontend')
const chat = resolve(vendor, 'source/packages/client/ui-chat/src/client/chat')
const desktopRequire = createRequire(resolve('apps/desktop/package.json'))
const { createElement } = desktopRequire('react')
const { renderToStaticMarkup } = desktopRequire('react-dom/server')

const bundled = await build({
  stdin: {
    contents: "export { useChatScroll } from './use-chat-scroll.ts'; export { ChatNavigation } from './use-chat-navigation.ts'",
    resolveDir: chat,
  },
  bundle: true, write: false, platform: 'node', format: 'cjs', external: ['react'],
})

const loadOlder = vi.fn()
const history = {
  isOpen: true, firstSeq: 12, hasMore: true, loadingOlder: false, historyLoadStatus: 'idle',
  loadOlder, consumeOlder: () => false, loadThrough: async () => {},
}

function loadChat() {
  const frames: Array<() => void> = []
  const context = {
    module: { exports: {} },
    require: desktopRequire,
    requestAnimationFrame: (callback: () => void) => frames.push(callback),
  }
  runInNewContext(bundled.outputFiles[0]!.text, context)
  const { ChatNavigation, useChatScroll } = context.module.exports as {
    ChatNavigation: new (
      viewport: { confirmHistoryStart: () => boolean; stopPreserving: () => void; cancelHistoryPrepend: () => void },
      reading: { followingTail: boolean; pauseFollowing: () => void },
      input: typeof history,
      onBusyTurn: () => void,
    ) => { setInput: (input: typeof history) => void; requestHistoryCheck: () => void; loadEarlier: () => void }
    useChatScroll: (input: Record<string, unknown>) => { followingTail: boolean }
  }
  return { ChatNavigation, useChatScroll, frames }
}

it('uses the vendored scroll hook as-is in the desktop build', () => {
  const buildSource = readFileSync(resolve(vendor, 'build.mjs'), 'utf8')
  expect(buildSource.includes('packages/client/ui-chat/src/client/chat/use-chat-scroll.ts')).toBe(false)
})

it('renders the first conversation without throwing when history is available', () => {
  const { useChatScroll } = loadChat()
  function Conversation() {
    const scroll = useChatScroll({
      ...history, order: ['first'], lastKey: 'first', lastIsUser: true,
      steeringId: null, submissionId: null, submissionSteers: false, running: false,
      deferCompletedTurns: false, loadedTurns: [{ turn: 1 }],
      chatScroll: { read: () => null }, transcriptView: 'standard',
    })
    return createElement('article', { 'data-following-tail': scroll.followingTail }, 'Conversation')
  }
  expect(renderToStaticMarkup(createElement(Conversation))).toBe(
    '<article data-following-tail="true">Conversation</article>',
  )
})

it('loads history at a confirmed top edge, then waits for an explicit retry after a failure', () => {
  loadOlder.mockClear()
  const { ChatNavigation, frames } = loadChat()
  const reading = { followingTail: true, pauseFollowing: vi.fn() }
  const viewport = { confirmHistoryStart: vi.fn(() => true), stopPreserving: vi.fn(), cancelHistoryPrepend: vi.fn() }
  const navigation = new ChatNavigation(viewport, reading, history, () => {})
  navigation.requestHistoryCheck()
  expect(frames).toHaveLength(0)

  reading.followingTail = false
  navigation.requestHistoryCheck()
  navigation.requestHistoryCheck()
  expect(frames).toHaveLength(1)
  frames.shift()!()
  expect(loadOlder).toHaveBeenCalledTimes(1)

  navigation.setInput({ ...history, historyLoadStatus: 'error' })
  navigation.requestHistoryCheck()
  expect(frames).toHaveLength(0)
  expect(loadOlder).toHaveBeenCalledTimes(1)

  navigation.loadEarlier()
  expect(loadOlder).toHaveBeenCalledTimes(2)
})
