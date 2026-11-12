import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const apiKey = process.env.COMMAND_GO_API_KEY?.trim()
if (!apiKey) {
  console.error('Set COMMAND_GO_API_KEY in this terminal before launching Command Go.')
  process.exit(1)
}

const env = {
  ...process.env,
  MCU_MODEL_PROVIDER: 'command-go',
  MCU_MODEL_ID: 'deepseek/deepseek-v4.1-flash',
  MCU_MODEL_SUPPORTS_IMAGES: '0',
  MCU_MODEL_NAME: 'deepseek/deepseek-v4.1-flash',
  MCU_MODEL_API: 'openai-completions',
  MCU_MODEL_BASE_URL: 'https://api.commandcode.ai/provider/v1',
  MCU_MODEL_API_KEY: apiKey,
}
for (const name of ['COMMAND_GO_API_KEY', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'MCU_DESKTOP_E2E', 'MCU_HOST_ENTRY',
  'MCU_DESKTOP_SMOKE', 'MCU_DESKTOP_DEMO', 'MCU_PROMPT']) delete env[name]

const electron = createRequire(import.meta.url)('electron')
const result = spawnSync(electron, [fileURLToPath(new URL('../apps/desktop', import.meta.url)), '--dsh-local-host'], { env, stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
