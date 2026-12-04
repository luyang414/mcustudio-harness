import { build } from 'esbuild'
import { expect, it, vi } from 'vitest'

it('keeps visible messages when earlier history is prepended or a read fails', async () => {
  const source = 'vendor/dsh-frontend/source/packages/client/ui-workspace/src/client/session-actions/SessionHistoryDialog.tsx'
  const bundle = await build({ entryPoints: [source], bundle: true, write: false, format: 'esm', jsx: 'automatic',
    plugins: [{ name: 'history-dialog-test', setup(build) {
      build.onResolve({ filter: /^(react(?:\/jsx-runtime)?|@deepseek-ai\/dsh-client-ui-primitives)$|\.module\.css$/ }, args =>
        ({ path: args.path, namespace: 'history-dialog-test' }))
      build.onLoad({ filter: /.*/, namespace: 'history-dialog-test' }, ({ path }) => ({ contents: path === 'react'
        ? 'export const { useState, useRef, useEffect } = globalThis.historyDialogHooks'
        : path === 'react/jsx-runtime'
          ? 'export const jsx = (type, props) => ({ type, props }); export const jsxs = jsx'
          : path.endsWith('.module.css') ? 'export default {}' : 'export const Button = "button", Modal = "dialog"' }))
    } }],
  })
  const states: unknown[] = []
  const refs: { current: unknown }[] = []
  let cursor = 0
  let mount: (() => () => void) | undefined
  vi.stubGlobal('historyDialogHooks', {
    useState(initial: unknown) {
      const index = cursor++
      if (!(index in states)) states[index] = initial
      return [states[index], (value: unknown) => {
        states[index] = typeof value === 'function' ? value(states[index]) : value
      }]
    },
    useRef: (initial: unknown) => {
      const index = cursor++
      return refs[index] ??= { current: initial }
    },
    useEffect: (effect: typeof mount) => { mount ??= effect },
  })
  let unmount: (() => void) | undefined
  try {
    const { SessionHistoryDialog } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.text).toString('base64'))
    const entry = (seq: number, text: string) => ({ event: { seq, type: 'user/message', data: {
      source: { kind: 'user' }, content: [{ type: 'text', text }],
    } } })
    type Change = { type: 'replace' | 'prepend'; entries: ReturnType<typeof entry>[]; hasMore: boolean }
    let publish!: (change: Change) => void
    const prepend = vi.fn().mockImplementationOnce(async () => {
      publish({ type: 'prepend', entries: [entry(1, 'earlier message'), entry(2, 'duplicate')], hasMore: true })
    }).mockRejectedValueOnce(new Error('page unavailable')).mockImplementationOnce(async () => {
      publish({ type: 'prepend', entries: [], hasMore: false })
    })
    const props = { title: 'History', close: vi.fn(), t: (key: string) => key, openHistory(options: { publish: typeof publish }) {
      publish = options.publish
      return { open: async () => publish({ type: 'replace', entries: [entry(2, 'first visible'), entry(3, 'last visible')], hasMore: true }),
        prepend, dispose: async () => {} }
    } }
    const render = () => { cursor = 0; return SessionHistoryDialog(props) }
    render()
    unmount = mount!()
    await Promise.resolve()
    const older = async () => { render().props.footer.props.onClick(); await Promise.resolve() }
    await older()
    expect(prepend).toHaveBeenNthCalledWith(1, { beforeSeq: 2, maxMessages: 100 })
    const messages = () => render().props.children.props.children.at(-1)
      .map((node: { props: { children: { props: { children: string } }[] } }) => node.props.children[1]!.props.children)
    expect(messages()).toEqual(['earlier message', 'first visible', 'last visible'])
    await older()
    expect(prepend).toHaveBeenNthCalledWith(2, { beforeSeq: 1, maxMessages: 100 })
    expect(JSON.stringify(render())).toContain('history.failed')
    expect(messages()).toEqual(['earlier message', 'first visible', 'last visible'])
    await older()
    expect(render().props.footer).toBe(false)
    expect(messages()).toEqual(['earlier message', 'first visible', 'last visible'])
  } finally { unmount?.(); vi.unstubAllGlobals() }
})
