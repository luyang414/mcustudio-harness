import { readFileSync } from 'node:fs'

export const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)

export function readJsonFile(file, label = file) {
  let source
  try {
    source = readFileSync(file, 'utf8')
  } catch (error) {
    throw new Error(`${label} is not readable: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    return JSON.parse(source)
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}
