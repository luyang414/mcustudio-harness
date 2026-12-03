import { basename, dirname, join, resolve } from 'node:path'
import type { ContextWithSystemEvent } from '@earendil-works/pi-coding-agent'
import { createHash } from 'node:crypto'
import { pathWithin, type projectResources } from './project-resources.js'

const filenames = ['AGENTS.override.md', 'AGENTS.md', 'CLAUDE.md', 'AGENTS.local.md', 'CLAUDE.local.md']
const maxRulesBytes = 64 * 1024
type Messages = ContextWithSystemEvent['messages']
type RootRulesIssue = 'unavailable' | 'budget-exceeded'

export function scopedInstructions(cwd: string, grants: ReturnType<typeof projectResources>) {
  const visited = new Set<string>()
  const root = resolve(cwd)
  let displayed = new Map<string, string>()
  let lastRootRulesIssue: RootRulesIssue | undefined
  return {
    reset() { visited.clear() },
    observe(results: readonly Messages[number][]) {
      for (const message of results) {
        if (message.role !== 'toolResult' || message.isError) continue
        const details = message.details as Record<string, unknown> | undefined
        const paths: string[] = []
        if (message.toolName === 'read_file' || message.toolName === 'list_files') {
          if (typeof details?.['path'] === 'string') paths.push(details['path'])
        } else if (message.toolName === 'find_files' || message.toolName === 'search_files') {
          // 06′：从工具 details 的结构化字段取路径，不从显示正文解析；单次结果最多 64 条。
          const raw = message.toolName === 'find_files' ? details?.['paths'] : details?.['matchedPaths']
          if (Array.isArray(raw)) {
            for (const value of raw.slice(0, 64)) if (typeof value === 'string') paths.push(value)
          }
        } else {
          // 命令输出 / MCP 自由文本不是可信路径来源，不能触发规则注入。
          continue
        }
        for (const rawPath of paths) {
          const path = resolve(root, rawPath)
          if (!pathWithin(root, path)) continue
          // list_files 的 path 本身是目录；其余工具给的是文件路径，取其父目录。
          let dir = message.toolName === 'list_files' ? path : dirname(path)
          const ancestors: string[] = []
          while (dir !== root && pathWithin(root, dir) && ancestors.length < 32) {
            ancestors.unshift(dir)
            dir = dirname(dir)
          }
          for (const directory of ancestors) if (visited.size < 128) visited.add(directory)
        }
      }
    },
    apply(messages: Messages, record: (changes: { action: 'set' | 'replace' | 'remove'; path: string; digest: string }[], issue?: RootRulesIssue) => void): Messages {
      const head = messages[0]
      if (head?.role !== 'system') return messages
      const entries: string[] = []
      const sources = new Map<string, string>()
      let budget = maxRulesBytes
      const mutableRoot = grants.hasMutableRootRules()
      const mutableRules = mutableRoot ? grants.readMutableRootRules() : undefined
      let rootRulesIssue: RootRulesIssue | undefined = mutableRoot && mutableRules === undefined ? 'unavailable' : undefined
      for (const dir of [root, ...visited]) {
        const approved = filenames.flatMap(name => {
          const path = join(dir, name)
          const mutable = dir === root && name === 'AGENTS.md' && mutableRoot
          const file = mutable ? mutableRules : grants.read(path)
          if (file === undefined) return []
          const content = file.text.replace(/^\uFEFF/u, '').trim()
          if (mutableRoot && dir === root && name === 'CLAUDE.md' && content === '@AGENTS.md') return []
          return [{ path, content, mutable }]
        })
        const overridden = approved.some(file => basename(file.path) === 'AGENTS.override.md')
        const seen = new Set<string>()
        for (const { path, content, mutable } of approved) {
          if (overridden && ['AGENTS.md', 'CLAUDE.md'].includes(basename(path))) continue
          if (content === '' || seen.has(content) || (basename(path) === 'CLAUDE.md' && content === '@AGENTS.md')) continue
          seen.add(content)
          const escaped = path.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
          const text = `<project_instructions path="${escaped}">\n${content}\n</project_instructions>`
          const bytes = Buffer.byteLength(text, 'utf8')
          if (bytes > budget) {
            if (mutable) rootRulesIssue = 'budget-exceeded'
            continue
          }
          entries.push(text)
          budget -= bytes
          if (mutable || dir !== root) sources.set(path, createHash('sha256').update(content).digest('hex'))
        }
      }
      const addenda = ['SYSTEM.md', 'APPEND_SYSTEM.md'].flatMap(name => {
        const file = grants.read(join(root, '.pi', name))
        if (file === undefined || Buffer.byteLength(file.text, 'utf8') > budget) return []
        budget -= Buffer.byteLength(file.text, 'utf8')
        return [file.text]
      })
      const changes = [...sources].filter(([path, digest]) => displayed.get(path) !== digest)
        .map(([path, digest]) => ({ action: displayed.has(path) ? 'replace' as const : 'set' as const, path, digest }))
      const removals = [...displayed].filter(([path]) => !sources.has(path)).map(([path, digest]) => ({ action: 'remove' as const, path, digest }))
      if (changes.length > 0 || removals.length > 0 || (rootRulesIssue !== undefined && rootRulesIssue !== lastRootRulesIssue)) {
        record([...changes, ...removals], rootRulesIssue)
        displayed = sources
      }
      lastRootRulesIssue = rootRulesIssue
      const sections = { ...head.sections }
      delete sections['project_context']
      delete sections['addendum']
      if (entries.length > 0) sections['project_context'] = `<project_context>\nProject-specific instructions and guidelines:\n\n${entries.join('\n\n')}\n</project_context>`
      if (addenda.length > 0) sections['addendum'] = `<addendum>\n${addenda.join('\n\n')}\n</addendum>`
      return messages.map((message, index) => {
        if (index === 0) return { ...head, sections }
        if (message.role !== 'system' || message.sections === undefined) return message
        const { project_context: _rules, addendum: _addendum, ...kept } = message.sections
        return { ...message, sections: kept }
      })
    },
  }
}
