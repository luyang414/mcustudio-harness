/** 会话上下文装配：把 context-engine 的装配器/Skills/Revision 收敛为一次可复用构建。 */

import type { StatusBarState } from '@agent-desktop/context-engine'
import {
  ContextAssembler,
  SkillCatalog,
  createAgentRevision,
  createHostContextProvider,
  type AgentRevision,
  type DynamicSegment,
  type HostSessionContext,
  type McpServerRevision,
  type RevisionStore,
  type ToolRevision,
} from '@agent-desktop/context-engine'

export interface SessionContextOptions {
  /** 静态系统提示词基座；不得含时间戳/租户/模式开关。 */
  staticBase: string
  toolNames?: readonly string[]
  /** chat 只读会话：静态提示词不得声明写/执行/完成工具。 */
  mode?: 'chat' | 'task'
  /** 项目 Skills 目录；缺省不加载 Skills。 */
  skills?: { cwd: string; agentDir: string; skillPaths?: readonly string[] }
  /** 命中后内联正文的 Skill 名；缺省只给索引。 */
  matchedSkills?: readonly string[]
  dynamic?: readonly DynamicSegment[]
  /** 状态栏：可传实时取值函数，保证每轮请求反映真实 Run 状态。 */
  status: StatusBarState | (() => StatusBarState)
  revision: {
    store: RevisionStore
    model: string
    modelParams?: Record<string, string | number | boolean>
    policyVersion: string
    runtimeVersion: string
    /** 工具 schema 版本；缺省按 toolNames 生成 schemaVersion='1'。 */
    tools?: readonly ToolRevision[]
    mcpServers?: readonly McpServerRevision[]
  }
}

export interface SessionContextBuild {
  provider: HostSessionContext
  revision: AgentRevision
  revisionRef: string
  skillDiagnostics: ReturnType<SkillCatalog['diagnostics']>
}

/** 生产装配入口：桌面端把 provider 传给 openHostSession，并用 revisionRef 绑定 Run。 */
export function buildSessionContext(options: SessionContextOptions): SessionContextBuild {
  const assembler = new ContextAssembler({
    staticBase: options.staticBase,
    ...(options.toolNames === undefined ? {} : { toolNames: options.toolNames }),
    ...(options.mode === undefined ? {} : { mode: options.mode }),
  })
  const catalog = options.skills === undefined
    ? undefined
    : SkillCatalog.open({
        cwd: options.skills.cwd,
        agentDir: options.skills.agentDir,
        ...(options.skills.skillPaths === undefined ? {} : { skillPaths: options.skills.skillPaths }),
      })
  const staticPrefix = [assembler.staticPrefix(), catalog?.indexText() ?? ''].filter((block) => block !== '').join('\n\n')
  const tools = options.revision.tools
    ?? (options.toolNames ?? []).map((name) => ({ name, schemaVersion: '1' }))
  const revision = createAgentRevision({
    model: options.revision.model,
    ...(options.revision.modelParams === undefined ? {} : { modelParams: options.revision.modelParams }),
    systemPrompt: staticPrefix,
    tools,
    skills: catalog?.contentHashes() ?? [],
    mcpServers: options.revision.mcpServers ?? [],
    policyVersion: options.revision.policyVersion,
    runtimeVersion: options.revision.runtimeVersion,
  })
  const revisionRef = options.revision.store.write(revision)
  const provider = createHostContextProvider({
    assembler,
    ...(catalog === undefined ? {} : { skills: catalog }),
    ...(options.matchedSkills === undefined ? {} : { matchedSkills: options.matchedSkills }),
    ...(options.dynamic === undefined ? {} : { dynamic: options.dynamic }),
    status: options.status,
    revisionRef,
  })
  return { provider, revision, revisionRef, skillDiagnostics: catalog?.diagnostics() ?? [] }
}
