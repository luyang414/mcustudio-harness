import { build } from 'esbuild'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'

type PasteHandlers = {
  intakeFiles(files: readonly File[], directories?: ReadonlySet<File>): void
  pasteText(text: string): void
}

type Editor = { dispatchCommand(command: object, event: unknown): boolean }

let composer: {
  createEditor(): Editor
  registerComposerKeymap(editor: Editor, handlers: PasteHandlers): () => void
  PASTE_COMMAND: object
}

beforeAll(async () => {
  const resolveDir = `${process.cwd()}/vendor/dsh-frontend`
  const bundle = await build({
    stdin: { resolveDir, contents: `
      export { createEditor, PASTE_COMMAND } from 'lexical'
      export { registerComposerKeymap } from './source/packages/client/ui-conversation/src/client/input/editor/keymap.ts'
    ` },
    bundle: true, write: false, platform: 'node', format: 'esm',
    plugins: [{
      name: 'quote-node-stub-for-paste-test',
      setup(build) {
        build.onResolve({ filter: /^\.\/QuoteNode\.tsx$/ }, () => ({ path: 'quote-node', namespace: 'paste-test' }))
        build.onLoad({ filter: /^quote-node$/, namespace: 'paste-test' }, () => ({ contents: 'export const $isQuoteNode = () => false' }))
        build.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({ path: 'ui-primitives', namespace: 'paste-test' }))
        build.onLoad({ filter: /^ui-primitives$/, namespace: 'paste-test' }, () => ({ contents: 'export const modalSelector = "[data-modal]"' }))
      },
    }],
  })
  composer = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0]!.text).toString('base64'))
})

afterEach(() => vi.unstubAllGlobals())

function paste(text: string, files: readonly File[], directory?: File) {
  const handlers = { intakeFiles: vi.fn(), pasteText: vi.fn() }
  const editor = composer.createEditor()
  const dispose = composer.registerComposerKeymap(editor, handlers)
  const preventDefault = vi.fn()
  try {
    const handled = editor.dispatchCommand(composer.PASTE_COMMAND, { preventDefault, clipboardData: {
      getData: () => text,
      items: files.map(file => ({ kind: 'file', getAsFile: () => file, webkitGetAsEntry: () => ({ isDirectory: file === directory }) })),
    } })
    return { ...handlers, handled, preventDefault }
  } finally { dispose() }
}

it('inserts the path of one native netlist without taking the attachment route', () => {
  const file = new File([], 'START V2.NET')
  const path = String.raw`"D:\Boards\START V2.NET"`
  const boardNetlistPasteText = vi.fn(() => path)
  vi.stubGlobal('localDshHost', { boardNetlistPasteText })
  const result = paste('', [file])
  expect(result.handled).toBe(true)
  expect(boardNetlistPasteText).toHaveBeenCalledExactlyOnceWith('', file)
  expect(result.pasteText).toHaveBeenCalledExactlyOnceWith(path)
  expect(result.intakeFiles).not.toHaveBeenCalled()
  expect(result.preventDefault).toHaveBeenCalledOnce()

  const withPathText = paste(path, [file])
  expect(boardNetlistPasteText).toHaveBeenLastCalledWith(path, file)
  expect(withPathText.pasteText).toHaveBeenCalledExactlyOnceWith(path)
  expect(withPathText.intakeFiles).not.toHaveBeenCalled()
})

it('retains ordinary clipboard text, file batches, and directories', () => {
  const netlist = new File([], 'START.NET')
  const image = new File([], 'diagram.png')
  const boardNetlistPasteText = vi.fn(() => undefined)
  vi.stubGlobal('localDshHost', { boardNetlistPasteText })
  expect(paste('plain text', []).pasteText).toHaveBeenCalledExactlyOnceWith('plain text')
  expect(paste('', [netlist, image]).intakeFiles).toHaveBeenCalledExactlyOnceWith([netlist, image], undefined)
  expect(paste('', [netlist], netlist).intakeFiles).toHaveBeenCalledExactlyOnceWith([netlist], new Set([netlist]))
  expect(boardNetlistPasteText).not.toHaveBeenCalled()
  expect(paste('', [image]).intakeFiles).toHaveBeenCalledExactlyOnceWith([image], undefined)
})
