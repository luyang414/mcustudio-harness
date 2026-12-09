import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import resolver from '../clock-resolve.cjs'

const { validateClockTree, validateClockValues } = resolver

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Error(`${path}: ${error.message}`)
  }
}

try {
  const { values } = parseArgs({
    options: { clock: { type: 'string' }, config: { type: 'string' } }
  })
  if (!values.clock) throw new Error('Usage: node tools/vendor-knowledge/validate-clock.mjs --clock <clock.json> [--config <clock-config.json>]')

  const clock = readJson(values.clock)
  const treeIssues = validateClockTree(clock)
  if (treeIssues.length) throw new Error(`${values.clock}: ${treeIssues.join(', ')}`)
  if (values.config !== undefined) {
    const configIssues = validateClockValues(clock, readJson(values.config))
    if (configIssues.length) throw new Error(`${values.config}: ${configIssues.join(', ')}`)
  }
  console.log('Clock validation passed.')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
