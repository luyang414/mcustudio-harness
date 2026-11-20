/**
 * 构建请求的工程归属策略。
 *
 * 只有平台/概览/构建记录窗和 DSH 工程窗两类发送方能提交或查询构建：平台类
 * 窗口使用主进程登记的工程归属，DSH 窗还需匹配当前活动工程。窗口编号、`hostInstanceId` 或其他 IPC 回执都不能代替这条归属判断；
 * 已知 `operationId` 也不是授权。
 */
export interface BuildFrameInput {
  /** 发送方是否属于已登记窗口（未知窗口为 undefined）。 */
  windowId: string | undefined
  /** 独立构建窗登记的工程根。 */
  buildWindowProject?: string
  /** 独立构建窗的主框架校验是否通过。 */
  buildWindowFrame: boolean
  /** DSH 工程窗主框架校验是否通过。 */
  dshFrame: boolean
  /** DSH 工程窗登记的工程根。 */
  projectWindowProject?: string
}

export function resolveBuildFrameProject(input: BuildFrameInput): string | undefined {
  if (input.windowId === undefined) return undefined
  if (input.buildWindowFrame && input.buildWindowProject !== undefined) return input.buildWindowProject
  if (input.dshFrame && input.projectWindowProject !== undefined) return input.projectWindowProject
  return undefined
}
