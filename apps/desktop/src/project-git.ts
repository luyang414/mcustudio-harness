import { execFile } from 'node:child_process'
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { resolveExecutable } from '@mcustudio/sandbox'

const execFileAsync = promisify(execFile)

const MANAGED_IGNORE_RULES = [
  '# McuStudio: generated embedded skill state. Keep .mcustudio/embeddedskills/config.json when sharing project defaults.',
  '/.mcustudio/embeddedskills/state/',
  '/.mcustudio/embeddedskills/build/',
  '/.mcustudio/embeddedskills/logs/',
  '/.mcustudio/embeddedskills/evidence/',
  '/.mcustudio/embeddedskills/*.lock',
] as const

// Templates can supply their own rules. This covers older templates that omit the file.
const FALLBACK_IGNORE = `# Build output
/build/
**/Objects/
**/Listings/
/EWARM/Debug/
/EWARM/Release/
/EIDE/build/
/MDK-ARM/*/*.crf
/MDK-ARM/*/*.dep
/MDK-ARM/*/*.lnp
/MDK-ARM/*/*.build_log.htm
*.o
*.obj
*.d
*.elf
*.axf
*.map
*.hex
*.bin

# IDE user state
*.uvguix.*
/EWARM/settings/

${MANAGED_IGNORE_RULES.join('\n')}
`

function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

function ensureManagedIgnore(projectRoot: string): string | undefined {
  const file = join(projectRoot, '.gitignore')
  let current: string
  try {
    current = readFileSync(file, 'utf8')
  } catch (error) {
    return `无法读取 .gitignore，已跳过 Git 初始化：${error instanceof Error ? error.message : String(error)}`
  }
  const lines = new Set(current.split(/\r?\n/u))
  const missing = MANAGED_IGNORE_RULES.filter(rule => !lines.has(rule))
  if (missing.length === 0) return undefined
  const prefix = current === '' || current.endsWith('\n') ? current : `${current}\n`
  try {
    writeFileSync(file, `${prefix}${missing.join('\n')}\n`, 'utf8')
  } catch (error) {
    return `无法写入 .gitignore，已跳过 Git 初始化：${error instanceof Error ? error.message : String(error)}`
  }
  return undefined
}

export async function runGitInit(projectRoot: string): Promise<void> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/iu.test(key)))
  const path = Object.entries(env).find(([key]) => /^PATH$/iu.test(key))?.[1] ?? ''
  const git = resolveExecutable(process.platform === 'win32' ? 'git.exe' : 'git',
    path.split(delimiter).filter(entry => isAbsolute(entry)).join(delimiter))
  if (git === undefined) throw Object.assign(new Error('Git not found on PATH'), { code: 'ENOENT' })
  await execFileAsync(git, ['init', '--quiet', '--template='], { cwd: projectRoot, env, windowsHide: true, timeout: 10_000 })
}

export async function initializeProjectGit(
  projectRoot: string,
  init: (projectRoot: string) => Promise<void> = runGitInit,
): Promise<string | undefined> {
  try {
    writeFileSync(join(projectRoot, '.gitignore'), FALLBACK_IGNORE, { flag: 'wx' })
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') {
      return `无法写入 .gitignore，已跳过 Git 初始化：${error instanceof Error ? error.message : String(error)}`
    }
  }
  const ignoreError = ensureManagedIgnore(projectRoot)
  if (ignoreError !== undefined) return ignoreError

  try {
    // Worktrees and submodules can use a .git file instead of a directory.
    let current = projectRoot
    for (;;) {
      if (lstatSync(join(current, '.git'), { throwIfNoEntry: false }) !== undefined) return undefined
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
    await init(projectRoot)
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return '未检测到 Git，版本管理未启用'
    return `Git 初始化失败：${error instanceof Error ? error.message : String(error)}`
  }
  return undefined
}
