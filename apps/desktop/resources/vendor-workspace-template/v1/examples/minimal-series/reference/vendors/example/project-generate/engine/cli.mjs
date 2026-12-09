import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const command = args[0]
const readArg = name => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const requestValue = readArg('--request')
if (!requestValue) throw new Error('--request is required')
const request = existsSync(requestValue)
  ? JSON.parse(readFileSync(requestValue, 'utf8'))
  : JSON.parse(requestValue)
const projectRoot = resolve(request.projectRoot)
const base = {
  contractVersion: 'project-generate/1',
  part: request.part,
  series: request.series,
  package: request.package,
  sdkVersion: request.sdkVersion,
  library: request.library,
  toolchain: request.toolchain,
  projectName: request.projectName,
  driverCopy: request.driverCopy,
}
const planHash = 'sha256:' + createHash('sha256').update(JSON.stringify(base)).digest('hex')
const files = ['Core/INC/main.h', 'Core/SRC/main.c', 'MDK-ARM/demo.uvprojx']
const expected = readArg('--expected-plan-hash')

if (command === 'plan') {
  process.stdout.write(JSON.stringify({ status: 'ok', command, planHash, projectRoot, files }) + '\n')
} else if (command === 'create') {
  if (expected !== planHash) throw new Error('expected plan hash does not match')
  mkdirSync(join(projectRoot, 'Core', 'INC'), { recursive: true })
  mkdirSync(join(projectRoot, 'Core', 'SRC'), { recursive: true })
  mkdirSync(join(projectRoot, 'MDK-ARM'), { recursive: true })
  writeFileSync(join(projectRoot, 'Core', 'INC', 'main.h'), '#pragma once\n')
  writeFileSync(join(projectRoot, 'Core', 'SRC', 'main.c'), '#include "main.h"\nint main(void) { return 0; }\n')
  writeFileSync(join(projectRoot, 'MDK-ARM', 'demo.uvprojx'), '<Project />\n')
  process.stdout.write(JSON.stringify({ status: 'ok', command, planHash, projectRoot, files }) + '\n')
} else if (command === 'verify') {
  if (expected !== planHash) throw new Error('expected plan hash does not match')
  const ok = files.every(file => existsSync(join(projectRoot, file)))
  process.stdout.write(JSON.stringify({ status: ok ? 'ok' : 'verify_failed', command, planHash, projectRoot, files }) + '\n')
  if (!ok) process.exitCode = 1
} else {
  throw new Error('unsupported command: ' + command)
}
