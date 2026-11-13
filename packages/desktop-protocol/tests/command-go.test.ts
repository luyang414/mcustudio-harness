import { expect, it } from 'vitest'
import { commandGoModel } from '../src/command-go.js'

it('records the verified one-million-token context for the default Command Go model', () => {
  expect(commandGoModel).toMatchObject({ modelId: 'deepseek/deepseek-v4.1-flash', contextWindow: 1_000_000 })
})
