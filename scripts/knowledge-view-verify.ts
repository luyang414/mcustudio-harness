/**
 * 只读硬件视图数据体检入口。
 *
 * 用法：
 *   pnpm knowledge:view:verify -- --pack <知识包目录> --part <料号> --package <封装> [--instance USART1]
 *     [--pclk <Hz>] [--ppre <n>] [--adc-div <n>]
 *
 * 该命令只读取 manifest 声明并校验过的 JSON，不执行 query.cjs，也不安装知识包。
 */
import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import {
  readKnowledgeViewsFromSource,
  verifyProjectSkill,
  type ClockInputs,
} from '../apps/agent-host/src/knowledge/index.ts'

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  if (index < 0) return undefined
  const value = process.argv[index + 1]
  if (value === undefined) throw new Error(`missing value for ${name}`)
  return value
}

function requiredOption(name: string): string {
  const value = option(name)
  if (value === undefined) throw new Error(`missing ${name}`)
  return value
}

function absoluteOption(name: string): string {
  const value = requiredOption(name)
  if (!isAbsolute(value)) throw new Error(`${name} must be an absolute path`)
  return resolve(value)
}

function integerOption(name: string): number | undefined {
  const value = option(name)
  if (value === undefined) return undefined
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`)
  return parsed
}

const pack = absoluteOption('--pack')
const part = requiredOption('--part')
const packageName = requiredOption('--package')
if (!existsSync(pack)) throw new Error(`pack does not exist: ${pack}`)

const pclk = integerOption('--pclk')
const ppre = integerOption('--ppre')
const adcDiv = integerOption('--adc-div')
const instance = option('--instance')
const clockInputs: ClockInputs = {
  ...(pclk === undefined ? {} : { pclkHz: pclk }),
  ...(ppre === undefined ? {} : { ppre }),
  ...(adcDiv === undefined ? {} : { adcDiv }),
}

const manifest = verifyProjectSkill(pack)
const views = readKnowledgeViewsFromSource(
  { directory: pack, manifest },
  {
    part,
    packageName,
    ...(instance === undefined ? {} : { instance }),
    ...(Object.keys(clockInputs).length === 0 ? {} : { clockInputs }),
  },
)

console.log(JSON.stringify({
  health: views.health,
  summary: {
    pins: views.pin.pins.length,
    instances: views.peripheral.instances.length,
    consumerPath: views.clock.selected.consumerPath,
    values: views.clock.selected.values,
  },
}, null, 2))

if (views.health.status === 'error') process.exitCode = 1
