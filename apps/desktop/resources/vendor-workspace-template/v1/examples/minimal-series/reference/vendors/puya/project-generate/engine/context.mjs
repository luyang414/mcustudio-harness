import { existsSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { fail } from './errors.mjs'
import { assertDirectory, assertEmptyDirectory } from './util/paths.mjs'

export function createContext({ request, packRoot, dataRoot, command = 'plan', allowNonEmpty = false }) {
  if (typeof packRoot !== 'string' || !isAbsolute(packRoot)) {
    fail('invalid_input', 'packRoot must be an absolute path', { field: 'packRoot' })
  }
  let resolvedPackRoot
  try {
    resolvedPackRoot = realpathSync.native(packRoot)
  } catch (error) {
    fail('invalid_input', `packRoot is not readable: ${error instanceof Error ? error.message : String(error)}`, { field: 'packRoot' })
  }
  if (!statSync(resolvedPackRoot).isDirectory()) fail('invalid_input', 'packRoot must be a directory', { field: 'packRoot' })

  const knowledgeRoot = dataRoot === undefined
    ? join(resolvedPackRoot, 'references', 'knowledge')
    : resolve(dataRoot)
  if (!existsSync(knowledgeRoot)) {
    fail('invalid_input', `knowledge data root is missing: ${knowledgeRoot}`, { field: 'dataRoot' })
  }
  let resolvedKnowledgeRoot
  try {
    resolvedKnowledgeRoot = assertDirectory(knowledgeRoot, 'dataRoot')
  } catch (error) {
    fail('invalid_input', error instanceof Error ? error.message : String(error), { field: 'dataRoot' })
  }

  const projectRoot = resolve(request.projectRoot)
  let projectRootState
  try {
    projectRootState = assertEmptyDirectory(projectRoot, 'projectRoot')
  } catch (error) {
    fail('invalid_input', error instanceof Error ? error.message : String(error), { field: 'projectRoot' })
  }
  if (projectRootState.exists && !projectRootState.empty && !allowNonEmpty) {
    fail('not_empty', 'projectRoot must be empty for create-only skeleton generation', { field: 'projectRoot' })
  }
  if (projectRootState.exists && !statSync(projectRoot).isDirectory()) {
    fail('invalid_input', 'projectRoot must be a directory', { field: 'projectRoot' })
  }

  return {
    command,
    packRoot: resolvedPackRoot,
    dataRoot: resolvedKnowledgeRoot,
    projectRoot,
    projectRootState,
    warnings: [],
  }
}
