import { execFile } from 'node:child_process'
import { lstatSync, writeFileSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import { resolveExecutable } from '@agent-desktop/sandbox'

const execFileAsync = promisify(execFile)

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
`

function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

async function runGitInit(projectRoot: string): Promise<void> {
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
