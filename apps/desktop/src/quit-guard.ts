/** 退出前任务查询的纯逻辑：与 Electron 解耦，便于用例覆盖。 */

import type { ActiveTaskView } from '@agent-desktop/desktop-protocol'

export interface QuitPrompt {
  message: string
  detail: string
}

/** 只有「确有活跃任务」且「有窗口可问」时才需要确认；没有窗口时不得阻塞退出。 */
export function needsQuitConfirmation(tasks: readonly ActiveTaskView[], canAsk: boolean): boolean {
  return tasks.length > 0 && canAsk
}

export function quitPrompt(tasks: readonly ActiveTaskView[]): QuitPrompt {
  return {
    message: `有 ${tasks.length} 个任务尚未结束`,
    detail: [
      ...tasks.map((task) => `${task.runId} · ${task.state}`),
      '',
      '退出会中断当前执行，已派发但结果未知的命令不会自动重试。',
    ].join('\n'),
  }
}
