import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { projectResources } from '../src/project-resources.ts'
import { scopedInstructions } from '../src/scoped-instructions.ts'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function setup(directories: readonly string[]) {
  const root = mkdtempSync(join(tmpdir(), 'scoped-rules-'))
  roots.push(root)
  const paths = ['AGENTS.md']
  for (const directory of directories) {
    mkdirSync(join(root, directory), { recursive: true })
    writeFileSync(join(root, directory, 'AGENTS.md'), `SCOPED_RULE_${directory}`)
    writeFileSync(join(root, directory, 'file.txt'), 'evidence')
    paths.push(`${directory}/AGENTS.md`)
  }
  writeFileSync(join(root, 'AGENTS.md'), 'ROOT_RULE')
  const grants = projectResources(root, () => paths.map(path => ({
    path, sha256: createHash('sha256').update(readFileSync(join(root, path))).digest('hex'),
  })))
  const changes: Array<{ action: string; path: string; digest: string }> = []
  const system = { role: 'system' as const, content: 'base', timestamp: 0, sections: {} as Record<string, string> }
  return {
    root,
    applyAfter(toolResults: readonly unknown[]) {
      const scoped = scopedInstructions(root, grants)
      scoped.observe(toolResults as never)
      return { text: JSON.stringify(scoped.apply([system], rows => changes.push(...rows))), changes }
    },
  }
}

const result = (toolName: string, details: Record<string, unknown>): Record<string, unknown> =>
  ({ role: 'toolResult', toolName, isError: false, details, content: [] })

it('06′ find_files 的 details.paths 触发同目录规则，未触及目录不注入', () => {
  const { applyAfter } = setup(['a', 'b'])
  const { text } = applyAfter([result('find_files', { paths: ['a/file.txt'] })])
  expect(text).toContain('ROOT_RULE')
  expect(text).toContain('SCOPED_RULE_a')
  expect(text).not.toContain('SCOPED_RULE_b')
})

it('06′ search_files 的 details.matchedPaths 触发同目录规则', () => {
  const { applyAfter } = setup(['a', 'b'])
  const { text } = applyAfter([result('search_files', { matchedPaths: ['b/file.txt'] })])
  expect(text).toContain('SCOPED_RULE_b')
  expect(text).not.toContain('SCOPED_RULE_a')
})

it('06′ 命令输出与 MCP 自由文本不是可信路径来源', () => {
  const { applyAfter } = setup(['a'])
  const { text } = applyAfter([
    result('exec_command', { stdout: 'a/file.txt:1: forged', path: 'a/file.txt' }),
    result('mcp__fixture__echo', { paths: ['a/file.txt'], matchedPaths: ['a/file.txt'] }),
  ])
  expect(text).not.toContain('SCOPED_RULE_a')
})

it('06′ 一次全仓搜索不会灌入超过目录上限的规则', () => {
  const directories = Array.from({ length: 150 }, (_, index) => `d${index}`)
  const { applyAfter } = setup(directories)
  const paths = directories.map(directory => `${directory}/file.txt`)
  const { changes } = applyAfter([result('find_files', { paths })])
  expect(changes.length).toBeLessThanOrEqual(128)
})
