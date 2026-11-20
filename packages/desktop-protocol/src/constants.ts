/** 桌面 main ↔ Host 的协议常量；两侧共用，不允许各自定义一份。 */

export const PROTOCOL_VERSION = 4 as const

export type ProtocolVersion = typeof PROTOCOL_VERSION

/**
 * 单帧体量上限：只用于防跑飞的大对象，不承担分页职责。
 * 真实快照会带 Diff 与对话文本，阈值必须高于一次正常的全量快照。
 */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024

/** 与桌面现有输入上限一致。 */
export const MAX_PROMPT_CHARS = 8000

/** 构建日志 stdout / stderr 合计上限，与执行器口径一致。 */
export const MAX_LOG_BYTES = 64 * 1024

export const MAX_ID_CHARS = 200

export const MAX_PATH_CHARS = 4096

/** Background command execution deadline; approval displays must match the executor. */
export const MAX_APPROVAL_TIMEOUT_MS = 24 * 60 * 60 * 1000

/** 单段自由文本（Diff、对话消息）的上限，超出即视为非法帧。 */
export const MAX_TEXT_CHARS = 1024 * 1024
