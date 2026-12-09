/**
 * DSH context responsibilities adapted to Pi's resource loader and prompt sections.
 * Skill catalog injection and compatibility roots also reference ThinkRail's Pi integration.
 * See DSH-027 / THINKRAIL-007 in vendor-provenance.json; no upstream runtime imports.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { loadSkills, parseSkillBlock, type InlineExtension,
  type ResourceLoader, type ToolDefinition } from '@earendil-works/pi-coding-agent'
import { boundedSkillCatalog, searchSkillCatalog } from './skill-catalog.js'
import { formatAgentStatus, type AgentStatusInput } from './agent-status.js'
import { carrySkills, loadRecord, SKILL_LOAD_METADATA } from './skill-carryover.js'
import { carryTodos, latestTodos, TODO_METADATA } from './todo-carryover.js'
import { formatSkillIndex, skillBodyOf } from './skills.js'
import { canonicalSkillName } from './skill-aliases.js'
import { resourceIdentity } from './project-resources.js'
import { scopedInstructions } from './scoped-instructions.js'

const MAX_SOURCE_BYTES = 1024 * 1024
const MAX_INSTRUCTION_CHARS = 64 * 1024
const TIME_REFRESH_MS = 10 * 60 * 1000
type LoadedSkills = ReturnType<ResourceLoader['getSkills']>

/** Preserve Pi's directory precedence, then load the other same-directory instruction files. */
type InstructionFiles = ReturnType<ResourceLoader['getAgentsFiles']>
export function mergeInstructionFiles(base: InstructionFiles, extraDirectories: readonly string[] = []): InstructionFiles {
  const agentsFiles: typeof base.agentsFiles = []
  const firstFiles = new Map(base.agentsFiles.map(file => [dirname(file.path), file.path]))
  for (const dir of extraDirectories) {
    if (firstFiles.has(dir)) continue
    const first = ['AGENTS.override.md', 'AGENTS.md', 'CLAUDE.md', 'AGENTS.local.md', 'CLAUDE.local.md']
      .map(name => join(dir, name)).find(path => existsSync(path))
    if (first !== undefined) firstFiles.set(dir, first)
  }
  for (const first of firstFiles.values()) {
    const seen = new Set<string>()
    let remaining = MAX_INSTRUCTION_CHARS
    const names = basename(first) === 'AGENTS.override.md' ? ['AGENTS.local.md', 'CLAUDE.local.md']
      : ['AGENTS.md', 'CLAUDE.md', 'AGENTS.local.md', 'CLAUDE.local.md']
    const candidates = [first, ...names.map(name => join(dirname(first), name))]
    for (const path of new Set(candidates)) {
      try {
        if (remaining <= 0 || !statSync(path).isFile() || statSync(path).size > MAX_SOURCE_BYTES) continue
        const content = readFileSync(path, 'utf8').replace(/^\uFEFF/u, '').trim()
        if (!content || seen.has(content) || (basename(path) === 'CLAUDE.md' && content === '@AGENTS.md')) continue
        seen.add(content)
        const bytes = Buffer.byteLength(content, 'utf8')
        if (bytes <= remaining) {
          agentsFiles.push({ path, content })
          remaining -= bytes
        } else {
          const clipped = Buffer.from(content, 'utf8').subarray(0, remaining).toString('utf8').replace(/\uFFFD+$/u, '')
          agentsFiles.push({ path, content: `${clipped}\n[Instructions truncated at context limit.]` })
          remaining = 0
        }
      } catch { /* Missing or unreadable instructions are not executable authority. */ }
    }
  }
  return { agentsFiles }
}

/** Pi owns .pi and .agents discovery/precedence; compatibility skills only fill missing names. */
export function compatibilitySkills(cwd: string, agentDir: string, base: LoadedSkills, projectTrusted: boolean): LoadedSkills {
  const userHome = process.env['HOME']?.trim() || homedir()
  const roots = [
    { path: join(cwd, '.claude', 'skills'), scope: 'project' as const },
    { path: join(cwd, '.codex', 'skills'), scope: 'project' as const },
    { path: join(userHome, '.claude', 'skills'), scope: 'user' as const },
    { path: join(process.env['CODEX_HOME']?.trim() || join(userHome, '.codex'), 'skills'), scope: 'user' as const },
  ].map(root => ({ ...root, path: resolve(root.path) }))
    .filter(root => (projectTrusted || root.scope !== 'project') && existsSync(root.path))
  const result = loadSkills({ cwd, agentDir, includeDefaults: false, skillPaths: roots.map(root => root.path) })
  const diagnostics = [...base.diagnostics, ...result.diagnostics]
  const canonicalFile = (path: string): string | undefined => {
    try { return realpathSync(path) } catch {
      diagnostics.push({ type: 'warning', path, message: 'Skill is no longer readable; refresh the catalog.' })
      return undefined
    }
  }
  const files = new Set<string>()
  const skills = base.skills.filter(skill => {
    const canonical = canonicalFile(skill.filePath)
    if (canonical === undefined) return false
    files.add(canonical)
    return true
  })
  const names = new Set(skills.map(skill => skill.name))
  for (const skill of result.skills) {
    const canonical = canonicalFile(skill.filePath)
    if (canonical === undefined || files.has(canonical)) continue
    if (names.has(skill.name)) {
      diagnostics.push({ type: 'warning', path: skill.filePath, message: `Compatibility Skill ${skill.name} is shadowed by a Pi resource.` })
      continue
    }
    const root = roots.find(root => inside(root.path, skill.filePath))
    if (root === undefined) continue
    skills.push({ ...skill, sourceInfo: { ...skill.sourceInfo, scope: root.scope } })
    names.add(skill.name)
    files.add(canonical)
  }
  return { skills, diagnostics }
}

function inside(root: string, path: string): boolean {
  const tail = relative(resolve(root), resolve(path))
  return !isAbsolute(tail) && tail !== '..' && !tail.startsWith(`..${sep}`)
}

function timeText(now: number, previous?: number): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  return `Current time: ${new Date(now).toISOString()}\nTime zone: ${zone}. Local time: ${new Date(now).toLocaleString('sv-SE', { timeZone: zone })}.\n`
    + `Elapsed since the preceding context: ${previous === undefined ? 'unavailable' : `${Math.max(0, Math.floor((now - previous) / 1000))}s`}.`
}

export interface CodingResourceFeatures {
  readonly budget: boolean
  readonly carryover: boolean
  readonly priorityPaths: readonly string[]
  readonly additionalPaths: readonly string[]
  readonly readManagedSkill?: (skillFile: string, path: string) => { text: string; version: string } | undefined
  readonly readSessionSkill?: (name: string, path: string) => { text: string; version: string; filePath: string; hostSelected?: true } | undefined
  readonly readProjectSkillReference?: (path: string, scope: string) => string | undefined
  /** Code-computed status provider; appended as a trailing custom message at turn end. */
  readonly agentStatus?: () => AgentStatusInput | undefined
}

/** All injections remain Pi-owned durable sections or boundary entries; no second history/loop. */
export function codingResources(getSkills: () => LoadedSkills, runtime: readonly string[],
  allowsSkill: (path: string, scope: string) => boolean = () => true,
  scoped?: ReturnType<typeof scopedInstructions>, features: CodingResourceFeatures = {
    budget: true, carryover: true, priorityPaths: [] as readonly string[], additionalPaths: [] as readonly string[],
  }): { tools: ToolDefinition[]; extension: InlineExtension } {
  const bounded = (skills: LoadedSkills['skills'], contextWindow: number | undefined) =>
    boundedSkillCatalog(skills, contextWindow, features.priorityPaths, features.additionalPaths)
  let explicitSkill: string | undefined
  let lastStatus: string | undefined
  let previousInstructions = new Map<string, string>()
  const admittedFiles = new Map<string, { canonical: string; version: string }>()
  const identity = (path: string) => {
    try {
      const managed = features.readManagedSkill?.(path, 'SKILL.md')
      return managed === undefined ? resourceIdentity(path) : { canonical: realpathSync(path), ...managed }
    } catch { return undefined }
  }
  const admitted = (path: string) => {
    const previous = admittedFiles.get(path)
    const current = identity(path)
    return current !== undefined && previous?.canonical === current.canonical && previous.version === current.version ? current : undefined
  }
  const extension: InlineExtension = pi => {
    let sampledAt: number | undefined
    pi.on('before_agent_start', (event, ctx) => {
      scoped?.reset()
      const options = event.systemPromptOptions
      explicitSkill = event.messageType === 'user' ? canonicalSkillName(parseSkillBlock(event.prompt)?.name ?? '') : undefined
      admittedFiles.clear()
      for (const skill of options.skills) {
        if (!allowsSkill(skill.filePath, skill.sourceInfo.scope)) continue
        const file = identity(skill.filePath)
        if (file !== undefined) admittedFiles.set(skill.filePath, { canonical: file.canonical, version: file.version })
      }
      const expanded = event.messageType === 'user' ? parseSkillBlock(event.prompt) : null
      const invoked = expanded === null
        ? undefined
        : options.skills.find(skill => skill.name === canonicalSkillName(expanded.name) && skill.filePath === expanded.location)
      const invokedFile = invoked === undefined ? undefined : admitted(invoked.filePath)
      if (invoked !== undefined && invokedFile !== undefined
        && expanded?.content === `References are relative to ${invoked.baseDir}.\n\n${skillBodyOf(invokedFile.text)}`) {
        pi.appendEntry(SKILL_LOAD_METADATA, { name: invoked.name, version: invokedFile.version })
      }
      const admittedSkills = options.skills.filter(skill => admittedFiles.has(skill.filePath))
      const catalog = features.budget ? bounded(admittedSkills, ctx.model?.contextWindow)
        : { entries: admittedSkills.filter(skill => !skill.disableModelInvocation), text: formatSkillIndex(admittedSkills) }
      options.sections['skills'] = catalog.text
      options.sections['runtime_context'] = runtime.join('\n\n')
      const now = Date.now()
      options.sections['time_context'] = timeText(now, sampledAt)
      sampledAt = now
      const currentInstructions = new Map(options.contextFiles.map(file => [file.path, createHash('sha256').update(file.content).digest('hex')]))
      const changes = [...currentInstructions].filter(([path, digest]) => previousInstructions.get(path) !== digest).map(([path, digest]) => ({ action: previousInstructions.has(path) ? 'replace' : 'set', path, digest }))
      for (const path of previousInstructions.keys()) if (!currentInstructions.has(path)) changes.push({ action: 'remove', path, digest: previousInstructions.get(path)! })
      previousInstructions = currentInstructions
      pi.appendEntry('coding-context-sources', {
        project_context: { changes },
        skills: { entries: catalog.entries.map(skill => ({ name: skill.name, description: skill.description })) },
        runtime_context: { sections: runtime.map((text, index) => ({ name: `runtime-${index + 1}`, text })) },
        time_context: { sections: [{ name: 'time_context', text: options.sections['time_context'] }] },
      })
    })
    pi.on('turn_end', event => {
      scoped?.observe(event.toolResults)
      const loads = event.toolResults.flatMap(result => {
        if (result.isError || result.toolName !== 'read_skill') return []
        const details = result.details as { name?: unknown; version?: unknown; kind?: unknown; fullBody?: unknown } | undefined
        if (details?.kind !== 'skill-body' || details.fullBody !== true) return []
        const loaded = loadRecord(details)
        return loaded === undefined ? [] : [{ type: 'custom' as const, customType: SKILL_LOAD_METADATA, data: loaded }]
      })
      if (loads.length > 0) return { entries: [...event.entries, ...loads] }
      return undefined
    })
    pi.on('context_with_system', (event, ctx) => {
      const scopedMessages = scoped?.apply(event.messages, (changes, rootRulesIssue) => {
        pi.appendEntry('coding-scoped-instruction-sources', { changes, ...(rootRulesIssue === undefined ? {} : { rootRulesIssue }) })
      }) ?? event.messages
      const revoked = getSkills().skills.filter(skill => admittedFiles.has(skill.filePath)
        && (!allowsSkill(skill.filePath, skill.sourceInfo.scope) || admitted(skill.filePath) === undefined))
      const head = scopedMessages[0]
      let allowedMessages = scopedMessages
      if (revoked.length > 0 && head?.role === 'system') {
        const names = new Set(revoked.map(skill => skill.name))
        const remaining = getSkills().skills.filter(skill => admittedFiles.has(skill.filePath) && !names.has(skill.name))
        const text = features.budget ? bounded(remaining, ctx.model?.contextWindow).text : formatSkillIndex(remaining)
        allowedMessages = scopedMessages.map((message, index) => {
          if (message.role !== 'system') return message
          const { skills: _stale, ...sections } = message.sections ?? {}
          return { ...message, sections: { ...sections, ...(index === 0 && text !== '' ? { skills: `<skills>\n${text}\n</skills>` } : {}) } }
        })
      }
      // 任务清单续接与 Skill 正文续接解耦：MCU_CODING_SKILL_CARRYOVER=0 不能关闭清单。
      const todoRecords = ctx.sessionManager.getBranch().flatMap(entry =>
        entry.type === 'custom' && entry.customType === TODO_METADATA ? [entry.data] : [])
      let messages = carryTodos(allowedMessages, latestTodos(todoRecords))
      if (features.carryover && messages.some(message => message.role === 'compactionSummary')) {
        const loaded = ctx.sessionManager.getBranch().flatMap(entry => {
          const row = entry.type === 'custom' && entry.customType === SKILL_LOAD_METADATA ? loadRecord(entry.data) : undefined
          return row === undefined ? [] : [row]
        })
        messages = carrySkills(messages, loaded, (name, version) => {
          const skill = getSkills().skills.find(candidate => candidate.name === name)
          if (skill === undefined || !allowsSkill(skill.filePath, skill.sourceInfo.scope)) return undefined
          const current = admitted(skill.filePath)
          if (current?.version !== version) return undefined
          return skillBodyOf(current.text)
        })
      }
      if (messages !== event.messages) return { messages }
      return undefined
    })
    pi.on('turn_end', (event, ctx) => {
      const entries = [...event.entries]
      let appended = false
      const now = Date.now()
      if (event.toolResults.length > 0 && sampledAt !== undefined && now - sampledAt >= TIME_REFRESH_MS) {
        const content = `<time_context>\nThis time reading supersedes earlier readings.\n${timeText(now, sampledAt)}\n</time_context>`
        sampledAt = now
        entries.push({ type: 'custom_message', customType: 'coding-time-context', content, display: false, details: { source: { sections: [{ name: 'time_context', text: content }] } } })
        appended = true
      }
      const base = features.agentStatus?.()
      if (base !== undefined) {
        const todoRecords = ctx.sessionManager.getBranch().flatMap(entry =>
          entry.type === 'custom' && entry.customType === TODO_METADATA ? [entry.data] : [])
        const todos = latestTodos(todoRecords)
        const content = formatAgentStatus({
          ...base,
          ...(todos === undefined ? {} : {
            todos: {
              completed: todos.filter(todo => todo.status === 'completed').length,
              inProgress: todos.filter(todo => todo.status === 'in_progress').length,
              pending: todos.filter(todo => todo.status === 'pending').length,
            },
          }),
        })
        // Only append when the computed status actually changed; the newest block stays closest to the next request.
        if (content !== lastStatus) {
          lastStatus = content
          entries.push({ type: 'custom_message', customType: 'coding-agent-status', content, display: false, details: { source: { sections: [{ name: 'agent_status', text: content }] } } })
          appended = true
        }
      }
      return appended ? { entries } : undefined
    })
  }
  const tool: ToolDefinition = {
    name: 'read_skill', label: 'Read Skill',
    description: 'Load a Skill from the current catalog by exact name, or read a text reference inside that Skill directory. Does not execute scripts or grant permissions. Explicit-only Skills require prior user invocation.',
    parameters: { type: 'object', properties: { name: { type: 'string' }, path: { type: 'string' },
      offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 2000 } }, required: ['name'], additionalProperties: false },
    async execute(_id, raw, signal) {
      signal?.throwIfAborted()
      const args = raw as { name: string; path?: string; offset?: number; limit?: number }
      const requestedName = canonicalSkillName(args.name)
      const path = args.path ?? 'SKILL.md'
      if (isAbsolute(path) || path.includes(':') || path.includes('\0') || path.split(/[/\\]/u).some(part => part === '..')) throw new Error('Skill reference must stay inside its directory.')
      const page = (text: string, version: string, body: boolean, root?: string) => {
        if (text.includes('\0')) throw new Error('Skill reference must be a text file.')
        const lines = text.split('\n')
        const start = args.offset ?? 0
        const end = Math.min(lines.length, start + (args.limit ?? 1000))
        const slice = lines.slice(start, end).join('\n')
        const truncated = end < lines.length || slice.length > 64 * 1024
        signal?.throwIfAborted()
        const location = root === undefined ? '' : `Directory: ${root}\n`
        return { content: [{ type: 'text' as const, text: `Skill: ${requestedName}\n${location}File: ${path}\n${slice.slice(0, 64 * 1024)}${truncated ? '\n[Truncated; continue with offset/limit.]' : ''}` }],
          details: { name: requestedName, path, kind: body ? 'skill-body' : 'skill-reference', truncated,
            ...(body && start === 0 && !truncated ? { fullBody: true, version } : {}) } }
      }
      const selected = features.readSessionSkill?.(requestedName, path.replaceAll('\\', '/'))
      if (selected !== undefined) {
        const root = dirname(selected.filePath)
        const current = loadSkills({ cwd: root, agentDir: root, skillPaths: [selected.filePath], includeDefaults: false })
        if (!current.skills.some(skill => skill.name === requestedName
          && (!skill.disableModelInvocation || explicitSkill === skill.name || selected.hostSelected === true))) {
          throw new Error('Skill unavailable; select an available Skill or refresh the catalog.')
        }
        return page(selected.text, selected.version, path === 'SKILL.md')
      }
      const skill = getSkills().skills.find(skill => skill.name === requestedName)
      if (!skill || !allowsSkill(skill.filePath, skill.sourceInfo.scope) || (skill.disableModelInvocation && explicitSkill !== skill.name)) {
        throw new Error('Skill unavailable; select an available Skill or refresh the catalog.')
      }
      const admittedFile = admitted(skill.filePath)
      if (admittedFile === undefined) throw new Error('Skill changed; refresh the catalog before loading.')
      const { canonical } = admittedFile
      const current = loadSkills({ cwd: dirname(skill.filePath), agentDir: dirname(skill.filePath), skillPaths: [skill.filePath], includeDefaults: false })
      if (!current.skills.some(value => value.name === skill.name && value.description === skill.description
        && value.disableModelInvocation === skill.disableModelInvocation)) throw new Error('Skill changed; refresh the catalog before loading.')
      const root = dirname(canonical)
      const referencePath = resolve(root, args.path ?? basename(canonical))
      const target = realpathSync(referencePath)
      if (!inside(root, target)) throw new Error('Skill reference must stay inside its directory.')
      if (!statSync(target).isFile() || statSync(target).size > MAX_SOURCE_BYTES) throw new Error('Skill reference is not a supported text file or is too large.')
      const managed = target === canonical ? undefined : features.readManagedSkill?.(skill.filePath, path.replaceAll('\\', '/'))
      const reference = () => managed?.text ?? features.readProjectSkillReference?.(referencePath, skill.sourceInfo.scope) ?? readFileSync(target, 'utf8')
      return page(target === canonical ? admittedFile.text : reference(),
        admittedFile.version, target === canonical, root)
    },
  }
  const search: ToolDefinition = {
    name: 'skill_search', label: 'Search Skills',
    description: 'Find relevant Skills by keywords when the summary catalog does not include a match. Returns names and descriptions only.',
    parameters: { type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 256 },
      limit: { type: 'integer', minimum: 1, maximum: 8 } }, required: ['query'], additionalProperties: false },
    async execute(_id, raw, signal) {
      signal?.throwIfAborted()
      const { query, limit = 8 } = raw as { query: string; limit?: number }
      const matches = searchSkillCatalog(getSkills().skills.filter(skill => allowsSkill(skill.filePath, skill.sourceInfo.scope)
        && admitted(skill.filePath) !== undefined), query, limit)
        .map(skill => ({ name: skill.name, description: skill.description }))
      return { content: [{ type: 'text', text: JSON.stringify(matches) }], details: { matches } }
    },
  }
  return { tools: [tool, search], extension }
}
