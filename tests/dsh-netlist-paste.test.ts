import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { boardNetlistIntake } from '../apps/desktop/renderer/src/mcu/board-netlist-intake.ts'

type PasteHandlers = {
  intakeFiles(files: readonly File[], directories?: ReadonlySet<File>): boolean | void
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
  const { boardNetlistIntakeOverlay } = await import(new URL('../vendor/dsh-frontend/board-netlist-intake.mjs', import.meta.url).href)
  const keymap = 'packages/client/ui-conversation/src/client/input/editor/keymap.ts'
  const bundle = await build({
    stdin: { resolveDir, contents: `
      export { createEditor, PASTE_COMMAND } from 'lexical'
      export { registerComposerKeymap } from './source/packages/client/ui-conversation/src/client/input/editor/keymap.ts'
    ` },
    bundle: true, write: false, platform: 'node', format: 'esm',
    plugins: [{
      name: 'quote-node-stub-for-paste-test',
      setup(build) {
        build.onLoad({ filter: /[\\/]input[\\/]editor[\\/]keymap\.ts$/ }, async ({ path }) => ({
          contents: boardNetlistIntakeOverlay.apply(keymap, (await readFile(path, 'utf8')).replaceAll('\r\n', '\n')),
          loader: 'ts',
        }))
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

function paste(text: string, files: readonly File[], directory?: File, consumesFiles = false) {
  const handlers = { intakeFiles: vi.fn(() => consumesFiles), pasteText: vi.fn() }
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

it('lets shared intake consume a netlist paste without overwriting selected draft text', () => {
  const file = new File([], 'START V2.NET')
  const path = String.raw`"D:\Boards\START V2.NET"`
  const result = paste(path, [file], undefined, true)
  expect(result.handled).toBe(true)
  expect(result.intakeFiles).toHaveBeenCalledExactlyOnceWith([file], undefined)
  expect(result.pasteText).not.toHaveBeenCalled()
  expect(result.preventDefault).toHaveBeenCalledOnce()
})

it('retains ordinary clipboard text, file batches, and directories', () => {
  const netlist = new File([], 'START.NET')
  const image = new File([], 'diagram.png')
  expect(paste('plain text', []).pasteText).toHaveBeenCalledExactlyOnceWith('plain text')
  expect(paste('plain text', [image]).pasteText).toHaveBeenCalledExactlyOnceWith('plain text')
  expect(paste('', [netlist, image]).intakeFiles).toHaveBeenCalledExactlyOnceWith([netlist, image], undefined)
  expect(paste('', [netlist], netlist).intakeFiles).toHaveBeenCalledExactlyOnceWith([netlist], new Set([netlist]))
  expect(paste('', [image]).intakeFiles).toHaveBeenCalledExactlyOnceWith([image], undefined)
})

it('routes a native netlist above the attachment limit and leaves other files available for normal intake', () => {
  const netlist = new File([new Uint8Array(79_894)], 'START V2.NeT')
  const image = new File([], 'diagram.png')
  const path = String.raw`D:\Boards\普冉 START V2.NeT`
  const boardNetlistPasteText = vi.fn(() => path)
  vi.stubGlobal('localDshHost', { boardNetlistPasteText })
  expect(boardNetlistIntake([netlist, image], undefined, '检查 MCU 位号')).toEqual({
    kind: 'netlist', line: `Altium 网表：${path}`, files: [image],
  })
  expect(boardNetlistPasteText).toHaveBeenCalledExactlyOnceWith('', netlist)
  expect(boardNetlistIntake([netlist], undefined, path)).toEqual({ kind: 'netlist', line: '', files: [] })
  expect(boardNetlistIntake([netlist], undefined, String.raw`D:\Boards\old.NET`)).toMatchObject({ kind: 'error' })
  expect(boardNetlistIntake([netlist, new File([], 'other.NET')], undefined, '')).toMatchObject({ kind: 'error' })
})

it('keeps ordinary files and directories on the existing route and reports netlists with no valid local path', () => {
  const netlist = new File([], 'START.NET')
  const file = new File([], 'note.txt')
  expect(boardNetlistIntake([netlist], undefined, '')).toBeUndefined()
  const boardNetlistPasteText = vi.fn(() => undefined)
  vi.stubGlobal('localDshHost', { boardNetlistPasteText })
  expect(boardNetlistIntake([netlist, file], new Set([netlist]), '')).toBeUndefined()
  expect(boardNetlistPasteText).not.toHaveBeenCalled()
  expect(boardNetlistIntake([netlist], undefined, '')).toMatchObject({ kind: 'error' })
})
