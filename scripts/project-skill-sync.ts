/**
 * 按工程 knowledgeTargets[] 从本地知识库 Skill 目录清单选择并安装。
 *
 * 用法：
 *   pnpm knowledge:skill:sync -- --project <工作区> --catalog <catalog.json> --preference <用户级目录>
 */
import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { syncProjectSkills } from '../apps/agent-host/src/knowledge/index.ts'

function option(name: string): string {
  const index = process.argv.indexOf(name)
  if (index < 0 || process.argv[index + 1] === undefined) throw new Error(`missing ${name}`)
  const value = process.argv[index + 1]!
  if (!isAbsolute(value)) throw new Error(`${name} must be an absolute path`)
  return resolve(value)
}

const workspaceRoot = option('--project')
const catalogFile = option('--catalog')
const preferenceDirectory = option('--preference')
if (!existsSync(workspaceRoot)) throw new Error(`workspace does not exist: ${workspaceRoot}`)
if (!existsSync(catalogFile)) throw new Error(`catalog does not exist: ${catalogFile}`)

const result = syncProjectSkills({ workspaceRoot, catalogFile, preferenceDirectory })
console.log(JSON.stringify(result, null, 2))
