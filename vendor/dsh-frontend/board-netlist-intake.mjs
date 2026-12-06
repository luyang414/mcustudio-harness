import { resolve } from 'node:path'
import { replaceOnce } from '../../scripts/dsh-reference-preview.mjs'

const conversation = 'packages/client/ui-conversation/src/client/'
const bar = conversation + 'skeleton/InputBar.tsx'
const keymap = conversation + 'input/editor/keymap.ts'
const binding = conversation + 'input/editor/view-binding.ts'
const keyboard = conversation + 'contract/draft-editor.ts'
const input = resolve(import.meta.dirname, '../../apps/desktop/renderer/src/mcu/board-netlist-intake.ts').replaceAll('\\', '/')
const intakeSignature = 'files: readonly File[], directories?: ReadonlySet<File>'

export const boardNetlistIntakeOverlay = {
  input,
  targets: [keymap, binding, keyboard],

  apply(file, source) {
    if (file === keymap) {
      const start = source.indexOf('      const host = (globalThis')
      const end = source.indexOf("      if (text === '') {", start)
      if (start < 0 || end < 0) throw new Error('Missing DSH clipboard intake anchors')
      const text = replaceOnce(source, source.slice(start, end),
        `      if (files.length > 0 && handlers.intakeFiles(files, directories.size === 0 ? undefined : directories)) {
        event.preventDefault()
        return true
      }
`)
      return replaceOnce(text, `intakeFiles(${intakeSignature}): void`, `intakeFiles(${intakeSignature}): boolean | void`)
    }
    if (file === binding) {
      const text = replaceOnce(source, `intakeFiles: (${intakeSignature}) => void`, `intakeFiles: (${intakeSignature}) => boolean`)
      return replaceOnce(text, 'intakeFiles: (files, directories) => { gate.current.intakeFiles(files, directories) },',
        'intakeFiles: (files, directories) => gate.current.intakeFiles(files, directories),')
    }
    if (file === keyboard) {
      const text = replaceOnce(source, "import type { InputState } from './input.ts'",
        "import type { DraftInitializationOptions, DraftInitializationResult, InputState } from './input.ts'")
      return replaceOnce(text, '  paste(text: string): void',
        '  paste(text: string): void\n  requestDraftInitialization(options: DraftInitializationOptions): DraftInitializationResult')
    }
    if (file === bar) {
      let text = replaceOnce(source, '  const imageLimits = useProjection(\'imageLimits\')',
        "  const imageLimits = useProjection('imageLimits')\n  const mcuNetlists = useProjection('agentPreset') === 'mcu'")
      text = replaceOnce(text, `const intakeFiles = useCallback((${intakeSignature}): void => {`, `const intakeFiles = useCallback((${intakeSignature}): boolean => {`)
      text = replaceOnce(text, '      || addFiles === undefined || files.length === 0) return',
        `      || addFiles === undefined || files.length === 0) return false
    const netlist = mcuNetlists && subagent === null && !promptDenied && keyboard !== undefined
      ? boardNetlistIntake(files, directories, keyboard.snapshot.draft) : undefined
    if (netlist?.kind === 'error') {
      showToast(netlist.message)
      return true
    }
    const attachmentsToAdd = netlist?.files ?? files`)
      text = replaceOnce(text, 'const images = files.filter(file => mediaTypes.includes(file.type))',
        'const images = attachmentsToAdd.filter(file => mediaTypes.includes(file.type))')
      text = replaceOnce(text, '      return addFiles(files, directories)',
        '      return attachmentsToAdd.length === 0 ? null : addFiles(attachmentsToAdd, directories)')
      text = replaceOnce(text,
        `    if (rejected !== null) showToast(rejected)
  }, [uploadDenied, locked, machineBusy, subagent, continuable, addFiles, attachments, imageLimits, showToast, t])`,
        `    if (rejected !== null) showToast(rejected)
    else if (netlist !== undefined && netlist.line !== '' && keyboard?.requestDraftInitialization({
      prompt: netlist.line, whenDraftExists: 'append',
    }) === 'blocked') showToast(t('attachment.dropBlocked'))
    return netlist !== undefined
  }, [uploadDenied, locked, machineBusy, subagent, continuable, addFiles, attachments, imageLimits, showToast, t, mcuNetlists, promptDenied, keyboard])`)
      return `import type {} from '@deepseek-ai/dsh-agent-preset-registry/types'
import { boardNetlistIntake } from ${JSON.stringify(input)}
${text}`
    }
    throw new Error(`Unknown DSH netlist intake overlay input: ${file}`)
  },
}
