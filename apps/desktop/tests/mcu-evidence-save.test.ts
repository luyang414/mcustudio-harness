import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { saveMcuEvidence } from '../src/mcu-evidence-save.js'

it('writes the exact preview bytes and performs no write when the dialog is cancelled', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mcu-evidence-save-'))
  try {
    const filePath = join(root, 'evidence.json')
    const preview = '{"format":"mcu-evidence-draft","context":"中文😀"}\n'
    const authorize = vi.fn()
    expect(await saveMcuEvidence(preview, async () => ({ canceled: true, filePath }), authorize)).toEqual({ cancelled: true })
    expect(await readdir(root)).toEqual([])
    expect(authorize).not.toHaveBeenCalled()
    expect(await saveMcuEvidence(preview, async () => ({ canceled: false, filePath }), authorize)).toEqual({ cancelled: false })
    expect(await readFile(filePath)).toEqual(Buffer.from(preview, 'utf8'))
    expect(await readdir(root)).toEqual(['evidence.json'])
  } finally { await rm(root, { recursive: true, force: true }) }
})

it('preserves the previous file and cleans the temporary bytes if authorization expires before replacement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mcu-evidence-save-'))
  try {
    const filePath = join(root, 'evidence.json')
    await writeFile(filePath, 'previous')
    const authorize = vi.fn().mockImplementationOnce(() => undefined).mockImplementationOnce(() => { throw new Error('context changed') })
    await expect(saveMcuEvidence('new preview', async () => ({ canceled: false, filePath }), authorize)).rejects.toThrow('context changed')
    expect(await readFile(filePath, 'utf8')).toBe('previous')
    expect(await readdir(root)).toEqual(['evidence.json'])
  } finally { await rm(root, { recursive: true, force: true }) }
})
