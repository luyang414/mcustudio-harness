import { resolve } from 'node:path'
import { replaceOnce } from '../../scripts/dsh-reference-preview.mjs'

const terminal = 'packages/client/ui-sidebar-terminal/src/client/'
const preview = 'packages/client/ui-sidebar-documentpreview/src/client/TextPreview.tsx'
const input = resolve(import.meta.dirname, '../../apps/desktop/renderer/src/adapters/desktop-client/terminal-diagnostics.ts').replaceAll('\\', '/')

export const terminalDiagnosticOverlay = {
  input,
  targets: [terminal + 'index.ts', terminal + 'terminal.tsx', preview],
  modules: ['@deepseek-ai/dsh-client-ui-sidebar-terminal', '@deepseek-ai/dsh-client-ui-sidebar-documentpreview'],

  apply(file, source) {
    if (file === preview) {
      const text = replaceOnce(source, '    if (row !== undefined) markLine(body, row, line)', [
        '    if (row !== undefined) {',
        '      markLine(body, row, line)',
        '      const column = navigation.params !== undefined && "column" in navigation.params ? navigation.params.column : undefined',
        '      markDiagnosticColumn(body, row, column)',
        '    }',
      ].join('\n'))
      return 'import { markDiagnosticColumn } from ' + JSON.stringify(input) + '\n' + text
    }
    if (file === terminal + 'index.ts') {
      return replaceOnce(source,
        'inject: (sessionId): TerminalBodyInjected => ({ ...inject(sessionId), hooks: { theme } })',
        'inject: (sessionId): TerminalBodyInjected & { terminalSessionId: SessionId } => ({ ...inject(sessionId), hooks: { theme }, terminalSessionId: sessionId })')
    }
    let text = replaceOnce(source,
      "PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'sidebarTerminal'> & InjectFace<TerminalBodyInjected>",
      "PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'sidebarTerminal'> & InjectFace<TerminalBodyInjected> & { terminalSessionId?: string }")
    text = replaceOnce(text, '{ useTabInfo, useTerminal, useTheme, view, t }: TerminalBodyProps',
      '{ useTabInfo, useTerminal, useTheme, view, t, terminalSessionId }: TerminalBodyProps')
    text = replaceOnce(text, "label={t('title')} theme={theme} />",
      "label={t('title')} theme={theme} diagnosticTarget={{ sessionId: terminalSessionId, signal: tab.signal, actions: tab.actions }} />")
    text = replaceOnce(text, 'function TerminalScreen({ state, model, visible, label, theme }: {',
      'function TerminalScreen({ state, model, visible, label, theme, diagnosticTarget }: {')
    text = replaceOnce(text, '  theme: ThemeSnapshot\n}): ReactNode {',
      '  theme: ThemeSnapshot\n  diagnosticTarget: { sessionId: string | undefined; signal: AbortSignal; actions: SidebarRightTabActions }\n}): ReactNode {')
    text = replaceOnce(text, '    xterm.open(node)', [
      '    xterm.open(node)',
      '    const resolveLocation = (globalThis as { __DSH_TERMINAL_LOCATION__?: ReturnType<typeof createTerminalLocationResolver>["run"] }).__DSH_TERMINAL_LOCATION__',
      '    const sessionId = diagnosticTarget.sessionId',
      '    const diagnosticLinks = resolveLocation === undefined || sessionId === undefined ? undefined : registerTerminalDiagnosticLinks(',
      '      xterm, () => current.current.visible && !diagnosticTarget.signal.aborted ? current.current.state.info?.id : undefined,',
      '      (id, path) => resolveLocation(sessionId, id, path),',
      '      (path, params) => diagnosticTarget.actions.openResource(sessionFileAddress(sessionId, path), { params }),',
      '    )',
    ].join('\n'))
    text = replaceOnce(text, '      input.dispose()', '      diagnosticLinks?.dispose()\n      input.dispose()')
    return [
      'import type { SidebarRightTabActions } from "@deepseek-ai/dsh-client-ui-sidebar-right/client"',
      'import { sessionFileAddress } from "@deepseek-ai/dsh-util-workspace-path"',
      'import { registerTerminalDiagnosticLinks, type createTerminalLocationResolver } from ' + JSON.stringify(input),
      text,
    ].join('\n')
  },

  assertEmitted(id, files) {
    if (!files.some(file => file.type === 'chunk' && Object.keys(file.modules).some(module => module.replaceAll('\\', '/') === input))) {
      throw new Error('Missing DSH terminal diagnostic adapter in ' + id)
    }
  },
}
