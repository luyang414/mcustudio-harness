/** 子进程环境白名单：默认不把宿主环境（含密钥）透给 MCP 服务器。 */

const ALLOWED_ENV_KEYS = [
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'WINDIR',
  'COMSPEC',
  'TEMP',
  'TMP',
  'TMPDIR',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'SHELL',
  'LANG',
  'LC_ALL',
  'TZ',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
] as const

const ALLOWED_UPPER: ReadonlySet<string> = new Set(ALLOWED_ENV_KEYS.map((key) => key.toUpperCase()))

/**
 * 只透传运行所需的最小环境；`extra` 是配置里显式声明的变量，可覆盖白名单值。
 * Windows 环境变量名大小写不敏感，按大写比对以保留宿主真实键名且不产生重复键。
 */
export function mcpProcessEnv(
  hostEnv: NodeJS.ProcessEnv,
  extra: Readonly<Record<string, string>> = {},
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const env: Record<string, string> = {}
  const allow = (key: string): boolean =>
    platform === 'win32' ? ALLOWED_UPPER.has(key.toUpperCase()) : (ALLOWED_ENV_KEYS as readonly string[]).includes(key)
  for (const [key, value] of Object.entries(hostEnv)) {
    if (typeof value !== 'string' || value === '') continue
    if (allow(key)) env[key] = value
  }
  for (const [key, value] of Object.entries(extra)) env[key] = value
  return env
}
