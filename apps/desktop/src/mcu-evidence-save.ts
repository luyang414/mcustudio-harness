import { randomUUID } from 'node:crypto'
import { open, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export async function saveMcuEvidence(
  text: string, select: () => Promise<{ canceled: boolean; filePath?: string }>, authorize: () => void,
): Promise<{ cancelled: boolean }> {
  const selected = await select()
  if (selected.canceled || selected.filePath === undefined) return { cancelled: true }
  authorize()
  const temporary = join(dirname(selected.filePath), `.mcu-evidence-${randomUUID()}.tmp`)
  const file = await open(temporary, 'wx', 0o600)
  try {
    try { await file.writeFile(text, 'utf8') } finally { await file.close() }
    authorize()
    await rename(temporary, selected.filePath)
  } finally {
    await rm(temporary, { force: true })
  }
  return { cancelled: false }
}
