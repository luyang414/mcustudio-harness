import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { TextDecoder, TextEncoder } from 'node:util'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { toolPresentation, toolResultPresentation } from '../apps/desktop/renderer/src/adapters/desktop-client/tool-presentation.js'

const source = resolve('vendor/dsh-frontend/source')
const manifest = JSON.parse(readFileSync(resolve(source, '../manifest.json'), 'utf8')) as { aliases: Record<string, string> }
const bundled = await build({ entryPoints: [resolve(source, 'packages/client/ui-tool/src/client/tool/models/terminal-card-model.ts')],
  bundle: true, write: false, platform: 'node', format: 'cjs',
  alias: Object.fromEntries(Object.entries(manifest.aliases).map(([id, path]) => [id, resolve(source, path)])) })
const context = { module: { exports: {} }, TextDecoder, TextEncoder }
runInNewContext(bundled.outputFiles[0]!.text, context)
const { terminalCardModel, terminalFailed } = context.module.exports as {
  terminalCardModel(block: unknown): { card: { output: string; exitCode: number | null } } | null
  terminalFailed(model: unknown): boolean
}

it.each([0, 1, null])('原版终端卡使用真实退出码 %s 判断失败，保留输出与退出码胶囊', exitCode => {
  const block = { type: 'tool-call', id: 'block', toolCallId: 'call', name: 'exec_command', args: '{"command":"node","args":["--test"]}',
    status: exitCode === 0 ? 'completed' : 'failed', ...(exitCode === null ? {} : { exitCode }),
    commandOutput: { stdout: 'actual output', stderr: '', cwd: 'C:/project', timedOut: false } } as const
  const call = toolPresentation(block)
  const result = toolResultPresentation(block)
  const card = terminalCardModel({ kind: 'tool', call: { name: call.name, argsRaw: call.arguments }, ...result })
  expect(card).not.toBeNull()
  expect(card?.card.output).toBe('actual output')
  expect(card?.card.exitCode).toBe(exitCode)
  expect(terminalFailed(card)).toBe(exitCode !== 0)
})
