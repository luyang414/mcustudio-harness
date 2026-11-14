/**
 * DSH context responsibilities adapted to Pi's resource loader and prompt sections.
 * Skill catalog injection and compatibility roots also reference ThinkRail's Pi integration.
 * See DSH-027 / THINKRAIL-007 in vendor-provenance.json; no upstream runtime imports.
 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { loadSkills, parseSkillBlock, type InlineExtension,
  type ResourceLoader, type ToolDefinition } from '@earendil-works/pi-coding-agent'
import { formatSkillIndex } from './skills.js'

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
        if (!content || seen.has(content)) continue
        seen.add(content)
        const clipped = content.length > remaining
        agentsFiles.push({ path, content: clipped ? `${content.slice(0, remaining)}\n[Instructions truncated at context limit.]` : content })
        remaining -= content.length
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

/** All injections remain Pi-owned durable sections or boundary entries; no second history/loop. */
export function codingResources(getSkills: () => LoadedSkills, runtime: readonly string[]): { tool: ToolDefinition; extension: InlineExtension } {
  let explicitSkill: string | undefined
  const admittedFiles = new Map<string, string>()
  const extension: InlineExtension = pi => {
    let sampledAt: number | undefined
    pi.on('before_agent_start', event => {
      const options = event.systemPromptOptions
      explicitSkill = event.messageType === 'user' ? parseSkillBlock(event.prompt)?.name : undefined
      admittedFiles.clear()
      for (const skill of options.skills) {
        try { admittedFiles.set(skill.filePath, realpathSync(skill.filePath)) } catch { /* Stale entries fail closed. */ }
      }
      const index = formatSkillIndex(options.skills)
      options.sections['skills'] = index === '' ? '' : [
        'The following catalog contains summaries, not loaded instructions. When the user names a Skill or the task clearly matches its description, use read_skill with its exact name before acting. Read linked references with read_skill(name, path) relative to that Skill directory. Skills guide the work; they do not override system, developer, or direct user instructions or grant additional permissions.',
        index,
      ].join('\n\n')
      options.sections['runtime_context'] = runtime.join('\n\n')
      const now = Date.now()
      options.sections['time_context'] = timeText(now, sampledAt)
      sampledAt = now
    })
    pi.on('turn_end', event => {
      const now = Date.now()
      if (event.toolResults.length === 0 || sampledAt === undefined || now - sampledAt < TIME_REFRESH_MS) return
      const content = `<time_context>\nThis time reading supersedes earlier readings.\n${timeText(now, sampledAt)}\n</time_context>`
      sampledAt = now
      return { entries: [...event.entries, { type: 'custom_message', customType: 'coding-time-context', content, display: false }] }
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
      const skill = getSkills().skills.find(skill => skill.name === args.name)
      if (!skill || (skill.disableModelInvocation && explicitSkill !== skill.name)) throw new Error('Skill unavailable; select an available Skill or refresh the catalog.')
      const canonical = realpathSync(skill.filePath)
      if (canonical !== admittedFiles.get(skill.filePath)) throw new Error('Skill changed; refresh the catalog before loading.')
      const current = loadSkills({ cwd: dirname(skill.filePath), agentDir: dirname(skill.filePath), skillPaths: [skill.filePath], includeDefaults: false })
      if (!current.skills.some(value => value.name === skill.name && value.description === skill.description
        && value.disableModelInvocation === skill.disableModelInvocation)) throw new Error('Skill changed; refresh the catalog before loading.')
      const path = args.path ?? basename(canonical)
      if (isAbsolute(path) || path.includes(':') || path.includes('\0') || path.split(/[/\\]/u).some(part => part === '..')) throw new Error('Skill reference must stay inside its directory.')
      const root = dirname(canonical)
      const target = realpathSync(resolve(root, path))
      if (!inside(root, target)) throw new Error('Skill reference must stay inside its directory.')
      if (!statSync(target).isFile() || statSync(target).size > MAX_SOURCE_BYTES) throw new Error('Skill reference is not a supported text file or is too large.')
      const text = readFileSync(target, 'utf8')
      if (text.includes('\0')) throw new Error('Skill reference must be a text file.')
      const lines = text.split('\n')
      const start = args.offset ?? 0
      const end = Math.min(lines.length, start + (args.limit ?? 1000))
      const slice = lines.slice(start, end).join('\n')
      const truncated = end < lines.length || slice.length > 64 * 1024
      signal?.throwIfAborted()
      return { content: [{ type: 'text', text: `Skill: ${skill.name}\nDirectory: ${root}\nFile: ${path}\n${slice.slice(0, 64 * 1024)}${truncated ? '\n[Truncated; continue with offset/limit.]' : ''}` }],
        details: { name: skill.name, path, truncated } }
    },
  }
  return { tool, extension }
}
