import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { validateCase, type EvalCase } from './run.ts'

const DEFAULT_CORPUS_DIR = join(import.meta.dirname, 'corpus')

export interface CorpusLoad {
  readonly cases: readonly EvalCase[]
  readonly errors: readonly { readonly id: string; readonly source: string; readonly error: string }[]
}

/**
 * Load trigger-only L3 cases. Each `.jsonl` file contains one Case v1 object per
 * line; `scripted` is intentionally absent because live mode must produce the
 * actions from the real model.
 */
export function loadCorpus(path = DEFAULT_CORPUS_DIR): CorpusLoad {
  if (!existsSync(path)) throw new Error(`corpus path does not exist: ${path}`)
  const files = statSync(path).isDirectory()
    ? readdirSync(path).filter(file => file.endsWith('.jsonl')).sort().map(file => join(path, file))
    : [path]
  const cases: EvalCase[] = []
  const errors: { id: string; source: string; error: string }[] = []
  const ids = new Set<string>()
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/u)
    for (const [index, line] of lines.entries()) {
      const text = line.trim()
      if (text === '') continue
      const source = `${basename(file)}:${index + 1}`
      let declaredId = source
      try {
        const raw = JSON.parse(text) as Record<string, unknown>
        if (typeof raw['id'] === 'string' && raw['id'] !== '') declaredId = raw['id']
        if (ids.has(declaredId)) {
          errors.push({ id: declaredId, source, error: `duplicate case id ${JSON.stringify(declaredId)}` })
          continue
        }
        ids.add(declaredId)
        cases.push(validateCase(raw, source))
      } catch (error) {
        errors.push({ id: declaredId, source, error: error instanceof Error ? error.message : String(error) })
      }
    }
  }
  return { cases, errors }
}
