import { importProject } from '../../../../tools/project/import-core.mjs'
import { fail } from './errors.mjs'

export function importConfig({ request }) {
  if (request === null || typeof request !== 'object' || typeof request['projectRoot'] !== 'string') {
    fail('invalid_input', 'projectRoot must be provided', { field: 'projectRoot' })
  }
  try {
    const result = importProject({
      projectRoot: request['projectRoot'],
      configurator: request['configurator'],
      packageName: request['package'],
      library: request['library'],
      knowledgePack: request['knowledgePack'],
      clock: request['clock'],
      onTargetChange: request['onTargetChange'],
      expectedSha256: request['expectedSha256'],
      expectedConfiguratorSha256: request['expectedConfiguratorSha256'],
      outFile: request['outFile'],
      write: request['write'] === true,
    })
    return {
      status: 'ok',
      command: 'import',
      contractVersion: 'project-generate/1',
      projectRoot: result.projectRoot,
      configuratorFile: result.configuratorFile,
      configuratorSha256: result.configuratorSha256,
      existingSha256: result.existingSha256,
      outFile: result.outFile,
      wrote: result.wrote,
      targetChanged: result.targetChanged,
      dropped: result.dropped,
      warnings: result.warnings,
      projectDescriptor: result.descriptor,
      merged: result.merged,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('no .mcustudio file')) fail('no_configurator', message, { field: 'projectRoot' })
    fail('invalid_input', message)
  }
}
