import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { fail } from './errors.mjs'

const existsDir = (path) => existsSync(path) && statSync(path).isDirectory()

export function scan({ request }) {
  if (typeof request?.projectRoot !== 'string' || !isAbsolute(request.projectRoot)) {
    fail('invalid_input', 'projectRoot must be an absolute path', { field: 'projectRoot' })
  }
  const projectRoot = realpathSync.native(resolve(request.projectRoot))
  if (!statSync(projectRoot).isDirectory()) fail('invalid_input', 'projectRoot must be a directory', { field: 'projectRoot' })

  const toolchains = []
  const ideRoots = {}
  const mdk = join(projectRoot, 'MDK-ARM')
  if (existsDir(mdk) && readdirSync(mdk).some((name) => name.endsWith('.uvprojx'))) {
    toolchains.push('MDK-ARM')
    ideRoots['MDK-ARM'] = mdk
  }
  const iar = join(projectRoot, 'EWARM')
  if (existsDir(iar) && readdirSync(iar).some((name) => name.endsWith('.ewp'))) {
    toolchains.push('IAR')
    ideRoots.IAR = iar
  }
  const eide = join(projectRoot, 'EIDE')
  if (existsDir(eide) && readdirSync(eide).some((name) => name.endsWith('.code-workspace'))) {
    toolchains.push('EIDE')
    ideRoots.EIDE = eide
  }
  if (existsSync(join(projectRoot, 'Makefile'))) toolchains.push('Makefile')
  if (existsSync(join(projectRoot, 'CMakeLists.txt'))) toolchains.push('CMake')

  const coreRoot = join(projectRoot, 'Core')
  const coreEntries = existsDir(coreRoot) ? readdirSync(coreRoot) : []
  const coreDirs = ['src', 'inc'].flatMap((expected) => coreEntries
    .filter((name) => name.toLowerCase() === expected && existsDir(join(coreRoot, name)))
    .map((name) => `Core/${name}`))
  const sourceDirs = [...coreDirs, 'Src', 'Inc', 'App', 'Drivers', 'Middlewares']
    .map((name) => ({ name, path: join(projectRoot, name) }))
    .filter(({ path }) => existsDir(path))
    .map(({ name }) => name)
  const includeDirs = [...coreDirs.filter((name) => name.toLowerCase() === 'core/inc'), 'Inc', 'include']
    .map((name) => join(projectRoot, name))
    .filter((path) => existsDir(path))
    .map((path) => path.replaceAll('\\', '/'))

  const sdkRoot = existsDir(join(projectRoot, 'Drivers')) ? projectRoot : undefined
  return {
    status: 'ok',
    command: 'scan',
    projectRoot,
    toolchains,
    ideRoots,
    sourceDirs,
    includeDirs,
    sdk: sdkRoot === undefined ? null : { root: sdkRoot, version: null },
    gaps: [
      ...(sdkRoot === undefined ? ['SDK root not detected'] : ['SDK version cannot be inferred from a generated project']),
      'Existing instances and IDE group details are not parsed in the P1 scan slice',
    ],
  }
}
