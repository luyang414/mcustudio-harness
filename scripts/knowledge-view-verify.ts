/**
 * 只读硬件视图数据体检入口。
 *
 * 用法：
 *   pnpm knowledge:view:verify -- --pack <知识包目录> --part <料号> --package <封装> [--instance USART1]
 *     [--clock <clock.values.json>]
 *
 * 该命令只读取 manifest 声明并校验过的 JSON，不执行 query.cjs，也不安装知识包。
 */
import { existsSync, readFileSync } from 'node:fs'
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

const pack = absoluteOption('--pack')
const part = requiredOption('--part')
const packageName = requiredOption('--package')
if (!existsSync(pack)) throw new Error(`pack does not exist: ${pack}`)

const instance = option('--instance')
const clockPath = option('--clock')
if (clockPath !== undefined && !isAbsolute(clockPath)) throw new Error('--clock must be an absolute path')
const clockInputs = clockPath === undefined
  ? undefined
  : JSON.parse(readFileSync(resolve(clockPath), 'utf8')) as ClockInputs

const manifest = verifyProjectSkill(pack)
const views = readKnowledgeViewsFromSource(
  { directory: pack, manifest },
  {
    part,
    packageName,
    ...(instance === undefined ? {} : { instance }),
    ...(clockInputs === undefined ? {} : { clockInputs }),
  },
)

console.log(JSON.stringify({
  health: views.health,
  summary: {
    pins: views.pin.pins.length,
    instances: views.peripheral.instances.length,
    consumerPath: views.clock.selected?.consumerPath ?? [],
    activePath: views.clock.selected?.activePath ?? null,
    values: views.clock.values,
  },
}, null, 2))

if (views.health.status === 'error') process.exitCode = 1
