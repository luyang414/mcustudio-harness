import { realpath } from 'node:fs/promises'
import { relative } from 'node:path'
import { inspectPresentedFile, MAX_PATH_CHARS, MAX_PRESENTED_DESCRIPTION_CHARS, MAX_PRESENTED_FILES, presentedFilesAt, presentedPathAt,
  type PresentedFile } from '@mcustudio/desktop-protocol'
import type { ToolDefinition } from '@mcustudio/runtime-pi'
import { workspaceFiles, workspacePath } from '@mcustudio/workspace-fs'

export function sessionPresentTool(workspaceRoot: string, activeTurn: () => string | undefined): ToolDefinition {
  return {
    name: 'present',
    label: 'Present files',
    description: 'Attach final, user-facing workspace files to the closing reply as preview cards. Select only the finished files the user should open. A workspace-relative or absolute path inside the project is accepted. Report any explicitly requested output outside the project by its actual location in the reply. This tool only reads files and does not validate a build, flash or run anything.',
    parameters: {
      type: 'object', required: ['files'], additionalProperties: false,
      properties: { files: { type: 'array', minItems: 1, maxItems: MAX_PRESENTED_FILES, items: {
        type: 'object', required: ['path'], additionalProperties: false,
        properties: {
          path: { type: 'string', minLength: 1, maxLength: MAX_PATH_CHARS },
          description: { type: 'string', maxLength: MAX_PRESENTED_DESCRIPTION_CHARS },
        },
      } } },
    } as never,
    async execute(_callId, input, signal) {
      signal?.throwIfAborted()
      const turn = activeTurn()
      if (turn === undefined) throw new Error('No active conversation turn for this delivery.')
      const files = (input as { files?: unknown } | null | undefined)?.files
      if (!Array.isArray(files) || files.length === 0 || files.length > MAX_PRESENTED_FILES) {
        throw new Error(`Expected files to be an array with 1 to ${MAX_PRESENTED_FILES} entries.`)
      }
      const root = await realpath(workspaceRoot)
      const selected = new Map<string, PresentedFile>()
      const rejected: string[] = []
      const invalid: number[] = []
      for (const [index, value] of (files as unknown[]).entries()) {
        signal?.throwIfAborted()
        const file = value as { path?: unknown; description?: unknown } | null | undefined
        if (typeof file !== 'object' || file === null || Array.isArray(file) || typeof file.path !== 'string'
          || file.path.length === 0 || file.path.length > MAX_PATH_CHARS
          || (file.description !== undefined && (typeof file.description !== 'string' || file.description.length > MAX_PRESENTED_DESCRIPTION_CHARS))) {
          invalid.push(index + 1)
          continue
        }
        let accepted = false
        try {
          if (/[\p{Cc}\p{Cs}"]/u.test(file.path) || file.path.split(/[\\/]/u).includes('..')
            || (process.platform !== 'win32' && file.path.includes('\\'))) throw new Error('Invalid file path')
          const absolute = workspacePath(workspaceRoot, file.path)
          const status = await inspectPresentedFile(absolute, request => workspaceFiles(root, request, workspaceRoot))
          if (status.status === 'ready') {
            const path = presentedPathAt(relative(root, status.absolutePath).replaceAll('\\', '/'), 'path')
            const key = process.platform === 'win32' ? path.toLowerCase() : path
            const description = file.description?.trim()
            const [receipt] = presentedFilesAt([{ path, ...(description ? { description } : {}) }], 'files')
            if (!selected.has(key)) selected.set(key, receipt!)
            accepted = true
          }
        } catch { /* Report unavailable paths without copying filesystem errors. */ }
        if (!accepted) rejected.push(JSON.stringify(file.path.slice(0, MAX_PRESENTED_DESCRIPTION_CHARS)))
      }
      const currentRoot = await realpath(workspaceRoot)
      signal?.throwIfAborted()
      if (currentRoot !== root || activeTurn() !== turn) throw new Error('The conversation turn or workspace changed before delivery.')
      const result = [...selected.values()]
      const unavailable = (invalid.length ? ` Invalid file entries: ${invalid.join(', ')}.` : '')
        + (rejected.length ? ` Could not preview in this workspace: ${rejected.join(', ')}.` : '')
      if (result.length === 0) throw new Error(`No files were presented.${unavailable}`)
      return { content: [{ type: 'text', text: `Presented ${result.length} file(s).${unavailable}` }], details: { presentedFiles: result } }
    },
  }
}
