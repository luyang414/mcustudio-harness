import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { ApprovalLedger } from '@agent-desktop/runtime-pi'
import { createCodingTools } from '../src/coding-tools.ts'

const roots: string[] = []
const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGPgEpH7DwABpAE8k4sOtwAAAABJRU5ErkJggg=='
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture(options: { supportsImages?: () => boolean; mode?: 'read-only' | 'workspace-write' } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'coding-image-'))
  roots.push(root)
  const tools = createCodingTools({
    workspaceRoot: root,
    ledger: new ApprovalLedger(),
    ...(options.mode === undefined ? {} : { mode: options.mode }),
    ...(options.supportsImages === undefined ? {} : { supportsImages: options.supportsImages }),
  })
  const execute = (name: string, params: unknown) => tools.find(tool => tool.name === name)!.execute(name, params, undefined, undefined, {} as never)
  return { root, tools, execute }
}

it('reads a PNG and returns the model-facing image envelope plus image block', async () => {
  const { root, execute } = fixture({ supportsImages: () => true })
  writeFileSync(join(root, 'diagram.png'), Buffer.from(pixel, 'base64'))
  const result = await execute('read_image', { file_path: 'diagram.png' })
  const text = (result.content[0] as { text: string }).text
  expect(text).toMatch(/^<path>diagram\.png<\/path>\n<type>image<\/type>\n<content>\nimage\/png image, 1x1 px, \d+ bytes\n<\/content>$/u)
  expect(result.content).toHaveLength(2)
  expect(result.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' })
  expect(result.content[1]).toMatchObject({ data: expect.any(String) })
  expect(result.details).toMatchObject({ path: join(root, 'diagram.png'), image: { mediaType: 'image/png', width: 1, height: 1 } })
})

it('detects an extension-less image from its signature', async () => {
  const { root, execute } = fixture({ supportsImages: () => true })
  writeFileSync(join(root, 'diagram'), Buffer.from(pixel, 'base64'))
  const result = await execute('read_image', { file_path: 'diagram' })
  expect(result.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' })
})

it('keeps read_image in read-only and plan tool lists', () => {
  expect(fixture({ mode: 'read-only' }).tools.map(tool => tool.name)).toContain('read_image')
  const plan = createCodingTools({ workspaceRoot: process.cwd(), ledger: new ApprovalLedger(), planMode: true })
  expect(plan.map(tool => tool.name)).toContain('read_image')
})

it('rejects unsupported extension, corrupt bytes, and an extension/content mismatch', async () => {
  const { root, execute } = fixture({ supportsImages: () => true })
  writeFileSync(join(root, 'drawing.bmp'), Buffer.from(pixel, 'base64'))
  await expect(execute('read_image', { file_path: 'drawing.bmp' })).rejects.toThrow(/unsupported image extension/u)
  writeFileSync(join(root, 'broken.png'), Buffer.from('not an image', 'utf8'))
  await expect(execute('read_image', { file_path: 'broken.png' })).rejects.toThrow(/not a supported PNG\/JPEG\/WebP\/GIF/u)
  writeFileSync(join(root, 'mismatch.jpg'), Buffer.from(pixel, 'base64'))
  await expect(execute('read_image', { file_path: 'mismatch.jpg' })).rejects.toThrow(/extension declares image\/jpeg/u)
})

it('rejects directories, paths outside the workspace, and oversized files', async () => {
  const { root, execute } = fixture({ supportsImages: () => true })
  mkdirSync(join(root, 'folder'))
  await expect(execute('read_image', { file_path: 'folder' })).rejects.toThrow(/directory/u)
  await expect(execute('read_image', { file_path: '../outside.png' })).rejects.toThrow(/outside workspace/u)
  writeFileSync(join(root, 'large.png'), Buffer.alloc(2 * 1024 * 1024 + 1, 0))
  await expect(execute('read_image', { file_path: 'large.png' })).rejects.toThrow(/larger than 2097152 bytes/u)
})

it('rejects a text-only model explicitly', async () => {
  const { root, execute } = fixture({ supportsImages: () => false })
  writeFileSync(join(root, 'diagram.png'), Buffer.from(pixel, 'base64'))
  await expect(execute('read_image', { file_path: 'diagram.png' })).rejects.toThrow(/requires a model that accepts image input/u)
})
