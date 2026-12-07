#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isProjectGenerateError } from './errors.mjs'
import { create } from './create.mjs'
import { importConfig } from './import.mjs'
import { plan } from './plan.mjs'
import { scan } from './scan.mjs'
import { verify } from './verify.mjs'

function parseArgs(argv) {
  const args = {}
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (!token.startsWith('--')) throw new Error(`unexpected argument: ${token}`)
    const key = token.slice(2)
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) throw new Error(`missing value for ${token}`)
    args[key] = value
    index += 1
  }
  return args
}

function readRequest(value) {
  if (value === undefined) throw new Error('--request is required')
  const source = value.trim().startsWith('{') ? value : readFileSync(resolve(value), 'utf8')
  return JSON.parse(source)
}

function usage() {
  return [
    'Usage: node engine/cli.mjs <plan|create|verify|scan|import> --request <json|file> [--pack <pack-root>] [--data <knowledge-root>] [--expected-plan-hash <sha256:...>]',
    '',
    'plan/verify/scan are read-only; create writes only to an empty projectRoot; import defaults to dry-run.',
  ].join('\n')
}

function writeError(error) {
  const status = isProjectGenerateError(error) ? error.code : 'io_error'
  const payload = {
    status,
    ...(isProjectGenerateError(error) && error.field !== undefined ? { field: error.field } : {}),
    message: error instanceof Error ? error.message : String(error),
  }
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
  process.exitCode = 1
}

function main() {
  const [command, ...rest] = process.argv.slice(2)
  if (command === undefined || command === '--help' || command === '-h') {
    process.stdout.write(`${usage()}\n`)
    return
  }
  if (command !== 'plan' && command !== 'create' && command !== 'verify' && command !== 'scan' && command !== 'import') {
    throw new Error(`command ${command} is not implemented; only plan, create, verify, scan and import are available`)
  }
  const args = parseArgs(rest)
  const request = readRequest(args.request)
  if (args['expected-plan-hash'] !== undefined) request.expectedPlanHash = args['expected-plan-hash']
  if (command === 'scan') {
    process.stdout.write(`${JSON.stringify(scan({ request }), null, 2)}\n`)
    return
  }
  if (command === 'import') {
    process.stdout.write(`${JSON.stringify(importConfig({ request }), null, 2)}\n`)
    return
  }
  if (args.pack === undefined) throw new Error('--pack is required')
  const options = { packRoot: resolve(args.pack), dataRoot: args.data === undefined ? undefined : resolve(args.data) }
  const result = command === 'plan'
    ? plan({ request, ...options })
    : command === 'create'
      ? create({ request, ...options })
      : verify({ request, ...options })
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    writeError(error)
  }
}
