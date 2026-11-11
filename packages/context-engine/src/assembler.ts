/** 上下文装配：静态前缀稳定、动态只追加末尾、状态栏永远在最后。 */

import { createHash } from 'node:crypto'
import { buildStaticSystemPrompt } from '@agent-desktop/runtime-pi'
import { mayAuthorize, neutralizeReservedMarkers, wrapUntrusted, type ContextAuthority } from './injection.js'
import { renderStatusBar, type StatusBarState } from './status-bar.js'

export interface DynamicSegment {
  id: string
  text: string
  /** 缺省按 user 处理；工具返回值/网页/文件必须显式标注。 */
  authority?: ContextAuthority
  source?: string
}

export interface ContextBuildInput {
  dynamic?: readonly DynamicSegment[]
  status?: StatusBarState
}

export interface AssembledContext {
  /** 缓存边界之前的静态前缀。 */
  prefix: string
  /** 缓存边界之后的动态片段 + 状态栏。 */
  suffix: string
  prompt: string
  /** 前缀字节长度；调用方据此判断缓存命中。 */
  boundary: number
  prefixHash: string
}

const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/
const TEMPLATE_MARKER = /\{\{|\$\{/
/** 租户 / 模式开关只能出现在缓存边界之后。 */
const RUNTIME_SWITCH = /^[ \t]*(tenant|mode)[ \t]*[:=]/imu

function assertStatic(text: string): void {
  if (ISO_TIMESTAMP.test(text)) throw new Error('static prompt must not contain a timestamp')
  if (TEMPLATE_MARKER.test(text)) throw new Error('static prompt must not contain runtime template markers')
  if (RUNTIME_SWITCH.test(text)) throw new Error('static prompt must not contain tenant/mode switches')
}

/**
 * 只接受构造期常量。时间戳、租户、模式开关只能进 `build()` 的动态段或状态栏，
 * 因此连续两轮的前缀字节相同。
 */
export class ContextAssembler {
  private readonly prefix: string

  constructor(options: { staticBase: string; toolNames?: readonly string[]; mode?: 'chat' | 'task' }) {
    assertStatic(options.staticBase)
    this.prefix = buildStaticSystemPrompt(options.staticBase, options.toolNames, options.mode ?? 'task')
  }

  staticPrefix(): string {
    return this.prefix
  }

  build(input: ContextBuildInput = {}): AssembledContext {
    const blocks: string[] = []
    for (const segment of input.dynamic ?? []) {
      const sanitized = neutralizeReservedMarkers(segment.text)
      const authority = segment.authority ?? 'user'
      blocks.push(mayAuthorize(authority)
        ? sanitized
        : wrapUntrusted(`${authority}:${segment.source ?? segment.id}`, sanitized))
    }
    if (input.status !== undefined) blocks.push(renderStatusBar(input.status))
    const suffix = blocks.length === 0 ? '' : `${blocks.join('\n\n')}\n`
    const prompt = suffix === '' ? this.prefix : `${this.prefix}\n\n${suffix}`
    return {
      prefix: this.prefix,
      suffix,
      prompt,
      boundary: Buffer.byteLength(this.prefix, 'utf8'),
      prefixHash: createHash('sha256').update(this.prefix, 'utf8').digest('hex'),
    }
  }
}
