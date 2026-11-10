/** 移植自 DSH `packages/util/lazy-require/src/index.ts`（MIT）。 */
import { createRequire } from 'node:module'

export function createLazyRequire<T>(specifier: string, parentURL: string | URL): () => T {
  const require = createRequire(parentURL)
  let loaded = false
  let value: T
  return () => {
    if (!loaded) {
      value = require(specifier) as T
      loaded = true
    }
    return value
  }
}
