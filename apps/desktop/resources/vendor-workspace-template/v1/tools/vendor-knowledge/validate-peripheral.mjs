import { parseArgs } from 'node:util'
import { readPeripheralCatalog } from '../build/lib/peripheral-format.mjs'

try {
  const { values } = parseArgs({ options: { catalog: { type: 'string' } } })
  if (!values.catalog) throw new Error('Usage: node tools/vendor-knowledge/validate-peripheral.mjs --catalog <parameters.json>')
  const { profiles } = readPeripheralCatalog(values.catalog)
  console.log(`Peripheral format validation passed (${profiles.size} profiles).`)
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
