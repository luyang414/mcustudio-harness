import { describe, expect, it } from 'vitest'
import { mcpProcessEnv } from '../src/env.ts'

describe('MCP 子进程环境白名单', () => {
  it('只保留运行必需变量，宿主密钥不外泄', () => {
    const env = mcpProcessEnv({
      PATH: '/usr/bin',
      HOME: '/home/user',
      OPENAI_API_KEY: 'sk-secret',
      AWS_SECRET_ACCESS_KEY: 'secret',
      GITHUB_TOKEN: 'token',
    })
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/user' })
  })

  it('空值不进入子进程环境', () => {
    expect(mcpProcessEnv({ PATH: '', HOME: '/home/user' })).toEqual({ HOME: '/home/user' })
  })

  it('配置显式声明的变量覆盖白名单值', () => {
    const env = mcpProcessEnv({ PATH: '/usr/bin' }, { PATH: '/opt/bin', MY_TOKEN: 'x' })
    expect(env).toEqual({ PATH: '/opt/bin', MY_TOKEN: 'x' })
  })

  it('Windows 下按不区分大小写匹配，且不产生重复键', () => {
    const env = mcpProcessEnv({ Path: 'C:\\Windows', SYSTEMROOT: 'C:\\Windows', TEMP: 'C:\\Temp' }, {}, 'win32')
    expect(env).toEqual({ Path: 'C:\\Windows', SYSTEMROOT: 'C:\\Windows', TEMP: 'C:\\Temp' })
    expect(Object.keys(env)).toHaveLength(3)
  })

  it('POSIX 下大小写敏感，未知大小写变体不放行', () => {
    expect(mcpProcessEnv({ Path: '/usr/bin' }, {}, 'linux')).toEqual({})
  })
})
