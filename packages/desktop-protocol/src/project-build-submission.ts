import { BUILD_BACKENDS, type ProjectBuildCommand } from './mcu-build.js'
import { child, enumAt, fail, guard, optionalAt, recordAt, stringAt } from './validation.js'

export const BUILD_CONFIG_ID_PATTERN = '^[A-Za-z0-9._-]{1,64}$'
const buildConfigIdPattern = new RegExp(BUILD_CONFIG_ID_PATTERN, 'u')
function onlyFields(record: Record<string, unknown>, path: string, fields: readonly string[]): void {
  for (const key of Object.keys(record)) {
    if (!fields.includes(key)) fail(child(path, key), 'unexpected field')
  }
}

function configIdAt(value: unknown, path: string): string {
  const id = stringAt(value, path, { max: 64 })
  if (!buildConfigIdPattern.test(id)) fail(path, 'invalid build configuration ID')
  return id
}

function commandAt(value: unknown, path: string): ProjectBuildCommand {
  const record = recordAt(value, path)
  if (Object.hasOwn(record, 'candidateId')) {
    onlyFields(record, path, ['candidateId'])
    return { candidateId: configIdAt(record['candidateId'], child(path, 'candidateId')) }
  }
  onlyFields(record, path, ['action', 'requestedBackend'])
  const action = enumAt(record['action'], child(path, 'action'), ['build'])
  const requestedBackend = optionalAt(record['requestedBackend'], child(path, 'requestedBackend'), (v, p) => enumAt(v, p, BUILD_BACKENDS))
  return { action, ...(requestedBackend === undefined ? {} : { requestedBackend }) }
}

export function parseProjectBuildSelection(value: unknown) {
  return guard(() => commandAt(value, 'params'))
}
