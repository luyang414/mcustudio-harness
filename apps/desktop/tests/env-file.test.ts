import { describe, expect, it } from 'vitest'
import { applyEnvFile, parseEnvFile } from '../src/env-file.js'

describe('desktop env file', () => {
  it('parses comments, export and quoted values', () => {
    expect(parseEnvFile(`# comment\nMCU_ACCOUNT_API_BASE='http://test/stage-api'\nexport COMMAND_GO_MODEL="flash"`)).toEqual({
      MCU_ACCOUNT_API_BASE: 'http://test/stage-api',
      COMMAND_GO_MODEL: 'flash',
    })
  })

  it('loads only MCU and model variables and ignores old VITE build values', () => {
    const env: NodeJS.ProcessEnv = {}
    applyEnvFile(`VITE_BASE_API='http://old/stage-api'\nVITE_AES_KEY=secret\nMCU_ACCOUNT_API_BASE='http://account/stage-api'\nCOMMAND_GO_MODEL=flash`, env)
    expect(env.MCU_ACCOUNT_API_BASE).toBe('http://account/stage-api')
    expect(env.COMMAND_GO_MODEL).toBe('flash')
    expect(env.VITE_BASE_API).toBeUndefined()
    expect(env.VITE_AES_KEY).toBeUndefined()
  })

  it('never overrides an explicitly set process environment', () => {
    const env: NodeJS.ProcessEnv = { MCU_ACCOUNT_API_BASE: 'http://explicit' }
    applyEnvFile('MCU_ACCOUNT_API_BASE=http://file', env)
    expect(env.MCU_ACCOUNT_API_BASE).toBe('http://explicit')
  })
})
