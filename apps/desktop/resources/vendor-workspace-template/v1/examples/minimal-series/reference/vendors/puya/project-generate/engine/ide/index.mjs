import { fail } from '../errors.mjs'
import { createMdkFiles } from './mdk.mjs'
import { createMakefileFiles } from './makefile.mjs'
import { createCmakeFiles } from './cmake.mjs'
import { createEideFiles } from './eide.mjs'
import { createIarFiles } from './iar.mjs'

const ADAPTERS = new Map([
  ['MDK-ARM', createMdkFiles],
  ['Makefile', createMakefileFiles],
  ['CMake', createCmakeFiles],
  ['EIDE', createEideFiles],
  ['IAR', createIarFiles],
])

export function createIdeFiles(model, readTemplate) {
  const adapter = ADAPTERS.get(model.ide.id)
  if (adapter === undefined) fail('unsupported', `toolchain ${model.ide.id} is not supported`, { field: 'toolchain' })
  return adapter(model, readTemplate)
}

export function supportedIdeIds() {
  return [...ADAPTERS.keys()]
}
