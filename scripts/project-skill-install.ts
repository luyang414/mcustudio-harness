/**
 * 项目知识库 Skill 安装入口。
 *
 * 用法：
 *   pnpm knowledge:skill:install --project <工作区> --source <kb-* 目录> --preference <用户级目录>
 *
 * 安装后 Skill 位于 <工作区>/.agent/<skill_id>/，并在用户级目录写入
 * project-resource-grants.json 与 knowledge/project-skills.json。
 */
import { existsSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { installProjectSkill } from '../apps/agent-host/src/knowledge/index.ts'

function option(name: string): string {
  const index = process.argv.indexOf(name)
  if (index < 0 || process.argv[index + 1] === undefined) throw new Error(`missing ${name}`)
  const value = process.argv[index + 1]!
  if (!isAbsolute(value)) throw new Error(`${name} must be an absolute path`)
  return resolve(value)
}

const workspaceRoot = option('--project')
const sourceDirectory = option('--source')
const preferenceDirectory = option('--preference')
if (!existsSync(workspaceRoot)) throw new Error(`workspace does not exist: ${workspaceRoot}`)
if (!existsSync(sourceDirectory)) throw new Error(`source does not exist: ${sourceDirectory}`)

const installed = installProjectSkill({ workspaceRoot, sourceDirectory, preferenceDirectory })
console.log(JSON.stringify(installed, null, 2))
