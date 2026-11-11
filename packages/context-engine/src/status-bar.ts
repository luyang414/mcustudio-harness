/** 状态栏：由代码维护、永远插在上下文末尾；动态内容不能伪造。 */

import { STATUS_MARKER } from '@agent-desktop/runtime-pi'

export { STATUS_MARKER }

export interface StatusBarState {
  state: string
  runId?: string
  revisionRef?: string
  enforcement?: string
  mode?: string
}

function oneLine(value: string, maxLength = 120): string {
  return value
    .replaceAll(STATUS_MARKER, '[mcu-status-escaped]')
    // oxlint-disable-next-line no-control-regex -- 控制字符必须从单行状态里剔除
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, maxLength)
}

/** 渲染唯一状态行；字段按 key 排序，值压成单行。 */
export function renderStatusBar(state: StatusBarState): string {
  const fields: Array<[string, string | undefined]> = [
    ['state', state.state],
    ['run', state.runId],
    ['revision', state.revisionRef],
    ['enforcement', state.enforcement],
    ['mode', state.mode],
  ]
  const pairs = fields
    .filter((entry): entry is [string, string] => entry[1] !== undefined && entry[1] !== '')
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, value]) => `${key}=${oneLine(value)}`)
  return `${STATUS_MARKER} ${pairs.join(' ')}`
}
