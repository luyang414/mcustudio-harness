import { matchesGlob, posix } from 'node:path'
import type { ToolDefinition } from '@agent-desktop/runtime-pi'
import type { KnowledgeReferencePin, KnowledgeSkillStore } from './skill-store.js'
import { listKnowledgeSourcePaths, readKnowledgeDocument, searchKnowledgeSources } from './source-tools.js'

const PREFIX = 'knowledge://'
const DOCUMENT_TOOL_NAMES = new Set(['read_file', 'find_files', 'search_files'])

function knowledgePath(path: string): { skillId: string; scope: 'manual' | 'sdk' | 'all'; segments: string[] } {
  const [skillId, scope, ...segments] = path.slice(PREFIX.length).replace(/\/$/u, '').split('/')
  // Reject path separators and control characters before using a virtual path.
  // eslint-disable-next-line no-control-regex
  const invalidSegment = /[\\:\u0000-\u001f]/u
  if (skillId === undefined || !/^[a-z0-9][a-z0-9-]*$/u.test(skillId)
    || (scope !== undefined && scope !== 'manual' && scope !== 'sdk')
    || segments.some(segment => segment === '' || segment === '.' || segment === '..' || invalidSegment.test(segment))) {
    throw new Error('Invalid knowledge path. Use knowledge://<skillId>/manual or knowledge://<skillId>/sdk.')
  }
  return { skillId, scope: scope ?? 'all', segments }
}

function positiveInteger(value: unknown, name: string, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be a positive integer up to ${max}`)
  }
  return value
}

function globMatches(path: string, glob: string | undefined): boolean {
  return glob === undefined || matchesGlob(glob.includes('/') ? path : posix.basename(path), glob)
}

function sourceText(text: string, offsetInput: unknown, limitInput: unknown) {
  if (text.includes('\0')) throw new Error('Knowledge document is not a text file.')
  const offset = positiveInteger(offsetInput, 'offset', 1)
  const limit = positiveInteger(limitInput, 'limit', 2000, 2000)
  const lines = text === '' ? [] : text.replace(/\r?\n$/u, '').split(/\r?\n/u)
  if (offset > Math.max(1, lines.length)) throw new Error(`offset ${offset} is beyond end of file (${lines.length} lines total)`)
  const output: string[] = []
  let used = 0
  let lineTruncated = false
  for (const line of lines.slice(offset - 1, offset - 1 + limit)) {
    const clipped = line.length > 1500
    const rendered = `${offset + output.length}: ${clipped ? `${line.slice(0, 1500)} [… line truncated …]` : line}`
    used += Buffer.byteLength(rendered) + 1
    if (used > 20_000) break
    output.push(rendered)
    lineTruncated ||= clipped
  }
  const endLine = offset + output.length - 1
  const eof = endLine >= lines.length
  const footer = eof ? `End of file (total ${lines.length} lines).` : `Showing lines ${offset}–${endLine}. Use offset=${endLine + 1} to continue.`
  return {
    text: [...output, footer].join('\n'),
    details: {
      startLine: offset, endLine, totalLines: lines.length, eof, truncated: !eof || lineTruncated,
      ...(eof ? {} : { nextOffset: endLine + 1 }),
      ...(lineTruncated ? { lineTruncated } : {}),
    },
  }
}

export function withKnowledgeDocuments(
  tools: ToolDefinition[], store: KnowledgeSkillStore | undefined, pins: (() => readonly KnowledgeReferencePin[] | undefined) | undefined,
): ToolDefinition[] {
  if (store === undefined || pins === undefined) return tools
  const resolveTarget = (skillId: string) => {
    const pin = pins()?.find(item => item.skillId === skillId)
    if (pin === undefined) throw new Error(`Knowledge Skill is not in this session: ${skillId}`)
    const entry = store.requireAvailable(pin)
    return {
      identity: { skillId, version: entry.version, contentFingerprint: entry.contentFingerprint },
      target: { directory: store.directory(entry), manifest: store.manifest(entry) },
    }
  }
  return tools.map(tool => {
    if (tool.name === 'write_file') return {
      ...tool,
      description: `${tool.description} To copy a pinned SDK text file byte-for-byte, pass its full knowledge://<skillId>/sdk/... URI as sourcePath instead of content. Use a path returned by find_files. No shell command is needed.`,
      promptSnippet: 'write_file(path, content or sourcePath) - write text or copy from a pinned SDK into the workspace',
      parameters: {
        ...tool.parameters,
        properties: {
          path: { type: 'string' },
          content: { type: 'string' },
          sourcePath: { type: 'string', description: 'Full knowledge://<skillId>/sdk/... file path. Mutually exclusive with content.' },
        },
        required: ['path'],
      },
      async execute(...args) {
        const [callId, input, signal, onUpdate, context] = args
        const { path, content, sourcePath } = (input ?? {}) as Record<string, unknown>
        if ((typeof content === 'string') === (typeof sourcePath === 'string')) {
          throw new Error('Provide exactly one of content or sourcePath.')
        }
        if (typeof sourcePath !== 'string') return tool.execute(...args)
        signal?.throwIfAborted()
        if (!sourcePath.startsWith(PREFIX)) throw new Error('sourcePath must be a full knowledge SDK file URI.')
        const { skillId, scope, segments } = knowledgePath(sourcePath)
        if (scope !== 'sdk' || segments.length === 0) throw new Error('sourcePath must identify an SDK file.')
        const { identity, target } = resolveTarget(skillId)
        const { text, sourceSha256 } = readKnowledgeDocument({ ...target, scope, path: `sdk/${segments.join('/')}` })
        if (text.includes('\0')) throw new Error('Knowledge SDK file is not a text file.')
        const result = await tool.execute(callId, { path, content: text }, signal, onUpdate, context)
        return { ...result, details: { ...result.details as object, sourcePath, sourceSha256, knowledgePin: identity } }
      },
    }
    if (!DOCUMENT_TOOL_NAMES.has(tool.name)) return tool
    const search = tool.name === 'search_files'
    return {
      ...tool,
      description: `${tool.description} Also accepts a pinned read-only knowledge://<skillId>/manual or /sdk path.${search
        ? ' For these paths, pattern is literal text with optional glob and ignoreCase. Use read_file for surrounding lines.' : ''}`,
      async execute(...args) {
        const [, input, signal] = args
        const params = input as Record<string, unknown> | undefined
        const path = params?.['path']
        if (typeof path !== 'string' || !path.startsWith(PREFIX) || params === undefined) return tool.execute(...args)
        signal?.throwIfAborted()
        const { skillId, scope, segments } = knowledgePath(path)
        const { target, identity } = resolveTarget(skillId)
        const base = `${PREFIX}${skillId}`
        const reply = (text: string, details: object) => ({
          content: [{ type: 'text' as const, text: `${base}@${identity.version} (${identity.contentFingerprint})\n${text}` }],
          details: { ...identity, ...details },
        })
        if (tool.name === 'read_file') {
          if (scope === 'all' || segments.length === 0) throw new Error('Pass a knowledge document path. Use find_files to list paths.')
          const file = segments.join('/')
          if (scope === 'manual' && (segments.length !== 1 || !file.endsWith('.md') || file === '.md')) {
            throw new Error('Use a manual chunk path returned by find_files or search_files.')
          }
          const { text, ...source } = readKnowledgeDocument(scope === 'manual'
            ? { ...target, scope, chunkId: decodeURIComponent(file.slice(0, -3)) }
            : { ...target, scope, path: `sdk/${file}` })
          const page = sourceText(text, params['offset'], params['limit'])
          const provenance = `${path} • ${source.sourceId} • ${source.sourceSha256}`
          const heading = source.scope === 'manual' ? [source.sectionPath, source.title].filter(Boolean).join(' ') : ''
          return reply([provenance, heading, page.text].filter(Boolean).join('\n'), {
            ...page.details, path, source,
          })
        }
        const root = scope === 'all' ? '' : [scope, ...segments].join('/')
        const pattern = params['pattern']
        if (typeof pattern !== 'string' || pattern.trim() === '') throw new Error('pattern must be a non-empty string')
        const glob = search ? params['glob'] : pattern
        const includesPath = (candidate: string) => (
          root === '' || candidate === root || candidate.startsWith(`${root}/`)
        ) && globMatches(candidate, typeof glob === 'string' ? glob : undefined)
        if (!search) {
          const limit = positiveInteger(params['limit'], 'limit', 200, 1000)
          const matches = listKnowledgeSourcePaths(target.directory, target.manifest, scope).filter(includesPath)
          const paths = matches.slice(0, limit).map(candidate => `${base}/${candidate}`)
          const truncated = matches.length > paths.length
          return reply([...paths, `Found ${paths.length} paths.${truncated ? ' Output capped. Narrow the path or glob.' : ''}`].join('\n'), {
            paths, scope: path, status: truncated ? 'truncated' : 'complete', returnedCount: paths.length, truncated,
          })
        }
        const limit = positiveInteger(params['limit'], 'limit', 20, 1000)
        const result = searchKnowledgeSources({ ...target, scope, query: pattern, limit, includesPath, ignoreCase: params['ignoreCase'] !== false })
        const hits = result.hits.map(hit => {
          const relative = hit.path.replace(/^references\/sources\//u, '')
          return { ...hit, path: `${base}/${relative}` }
        })
        const summary = result.truncated
          ? 'Search capped. Narrow the path or pattern.'
          : hits.length === 0 ? 'No matches found.' : `Found ${hits.length} matches.`
        return reply([...hits.map(hit => `${hit.path}:${hit.line}: ${hit.snippet}`), summary].join('\n'), {
          ...result, hits, scope: path, status: result.truncated ? 'truncated' : 'complete',
          returnedCount: hits.length, matchedPaths: [...new Set(hits.map(hit => hit.path))],
        })
      },
    }
  })
}
