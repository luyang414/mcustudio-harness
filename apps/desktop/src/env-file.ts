import { existsSync, readFileSync } from 'node:fs'

/** 解析简单 .env：支持注释、export、单/双引号；不做变量展开。 */
export function parseEnvFile(text: string): Record<string, string> {
  const values: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (line === '' || line.startsWith('#')) continue
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/u.exec(line)
    if (match === null) continue
    const key = match[1]!
    let value = match[2]!.trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    } else {
      const comment = value.indexOf(' #')
      if (comment >= 0) value = value.slice(0, comment).trimEnd()
    }
    values[key] = value
  }
  return values
}

/**
 * 只把桌面端认识的变量写入进程环境；旧软件的 VITE/AES 构建变量不会被带进来。
 * 显式进程环境优先于文件。
 */
export function applyEnvFile(text: string, env: NodeJS.ProcessEnv = process.env): void {
  for (const [key, value] of Object.entries(parseEnvFile(text))) {
    if (!key.startsWith('MCU') && !key.startsWith('COMMAND_GO_')) continue
    if (env[key] === undefined || env[key] === '') env[key] = value
  }
}

/** 按顺序加载存在的 env 文件；返回实际读取的路径。 */
export function loadEnvFiles(files: readonly (string | undefined)[], env: NodeJS.ProcessEnv = process.env): string[] {
  const loaded: string[] = []
  for (const file of files) {
    if (file === undefined || file.trim() === '' || !existsSync(file)) continue
    try {
      applyEnvFile(readFileSync(file, 'utf8'), env)
      loaded.push(file)
    } catch {
      // A malformed or unreadable local file must not prevent the desktop from starting.
    }
  }
  return loaded
}
