/**
 * 操作 Host 与主进程共用的版本号。
 *
 * 两侧都必须引用这里，不在桌面壳里另写字面量：schema 升级时若只有一侧改，
 * 主进程会以「version mismatch」拒绝启动，错误会指向协议而不是版本本身。
 */

/** utilityProcess 双向通道帧的协议版本；新增/变更帧字段时递增。 */
export const OPERATION_HOST_PROTOCOL_VERSION = 4

/**
 * SQLite `user_version` 目标值；`store.ts` 的迁移列表必须与它保持一致。
 * v4：DD-06 八态、配置快照、执行尝试、结果追加、占用与恢复记录。
 * v5：待确认计划（用户确认后才派发）。
 */
export const OPERATION_DATABASE_SCHEMA_VERSION = 5
