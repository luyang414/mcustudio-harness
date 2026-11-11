/** 把 ContextAssembler / SkillCatalog 收敛成 runtime-pi 可消费的 HostContextProvider。 */

import { createHash } from 'node:crypto'
import type { HostContextProvider } from '@agent-desktop/runtime-contracts'
import type { ContextAssembler, DynamicSegment } from './assembler.js'
import type { SkillCatalog } from './skills.js'
import type { StatusBarState } from './status-bar.js'

type Resolvable<T> = T | (() => T)

function resolve<T>(value: Resolvable<T> | undefined): T | undefined {
  return typeof value === 'function' ? (value as () => T)() : value
}

export interface HostSessionContextOptions {
  assembler: ContextAssembler
  skills?: SkillCatalog
  /** 命中后才披露正文的 Skill 名；正文只进动态段，静态前缀永远只有索引。 */
  matchedSkills?: readonly string[]
  dynamic?: Resolvable<readonly DynamicSegment[]>
  status?: Resolvable<StatusBarState>
  revisionRef?: string
}

export interface HostSessionContext extends HostContextProvider {
  prefixHash: string
}

/**
 * 静态前缀 = 装配器前缀 + Skills 索引（正文不出现）。
 * 动态后缀每次调用重新求值：命中正文 + 动态段 + 代码维护的状态栏（最后）。
 */
export function createHostContextProvider(options: HostSessionContextOptions): HostSessionContext {
  const index = options.skills?.indexText() ?? ''
  const staticPrefix = [options.assembler.staticPrefix(), index].filter((block) => block !== '').join('\n\n')

  const dynamicSuffix = (): readonly string[] => {
    const blocks: string[] = []
    const matched = options.matchedSkills ?? []
    const bodies = options.skills?.bodies(matched) ?? ''
    if (bodies !== '') blocks.push(bodies)
    const dynamic = options.dynamic === undefined ? undefined : resolve(options.dynamic)
    const status = options.status === undefined ? undefined : resolve(options.status)
    const suffix = options.assembler.build({
      ...(dynamic === undefined ? {} : { dynamic }),
      ...(status === undefined ? {} : { status }),
    }).suffix.trimEnd()
    if (suffix !== '') blocks.push(suffix)
    return blocks
  }

  const provider: HostSessionContext = {
    staticPrefix,
    prefixHash: createHash('sha256').update(staticPrefix, 'utf8').digest('hex'),
    ...(options.revisionRef === undefined ? {} : { revisionRef: options.revisionRef }),
    dynamicSuffix,
    systemPrompt: (): string => {
      const suffix = dynamicSuffix()
      return suffix.length === 0 ? staticPrefix : `${staticPrefix}\n\n${suffix.join('\n\n')}`
    },
  }
  return provider
}
