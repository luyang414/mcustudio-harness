import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '../../..')

function parseEnvFile(file: string): void {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq < 1) continue
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim()
    if (process.env[key] === undefined) process.env[key] = value
  }
}

/** 加载仓库根 .env（存在才加载，不覆盖已注入的环境变量）。 */
export function loadEnv(): void {
  parseEnvFile(join(repoRoot, '.env'))
}

export function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`missing env ${name}; copy .env.example to .env and fill it`)
  return value
}

export function relativeToRepo(absolutePath: string): string {
  return absolutePath.slice(repoRoot.length + 1).replaceAll('\\', '/')
}
