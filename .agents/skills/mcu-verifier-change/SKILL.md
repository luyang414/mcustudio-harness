---
name: mcu-verifier-change
description: Use when changing SuccessContract, Verifier, the completion state machine, or RegressionSet in mcustudio-harness — enforces L0 invariants and negative-control evidence.
---

# Changing the L0 Contract Layer

## 何时使用

修改 `SuccessContract` / `Verifier` / 完成状态机 / `RegressionSet` / `report_completion` 时使用。L0 是 S0 第一批，**不得后移**。

## 输入

- 变更的契约/状态机字段
- 受影响的 `packages/verifier`、`packages/domain`、事件 schema
- 现有负向测试与 `docs/testing.md`

## 步骤

1. 明确三态：`passed` / `partial` / `failed`，以及 `retryable`、`unmetItems`、`vetoes`、预算。
2. 检查完成路径：模型调用 `report_completion` 只置 `awaiting_verification`；Verifier 挂 `agent_before_settle`；`agent_settled` 只作通知。
3. 检查人工门禁：`passed` + `humanGate` → `awaiting_human_verification` → `done`；人工不能把 `failed` / `partial` 翻成 `done`。
4. 检查状态机边界：`partial` 终态、一票否决不重试、预算耗尽 `failed`、自然停止未 `report_completion` → `awaiting_user`、崩溃 → `interrupted`。
5. 写/更新负向测试：假成功必须失败；三态与 veto 可独立复判。
6. 同步更新 `docs/testing.md` 的契约测试小节与相关事件/文档。

## 检查清单

- [ ] 三态与 `retryable` 语义正确
- [ ] `report_completion` 不直接 `done`
- [ ] `agent_before_settle` 挂载正确
- [ ] 假成功负向用例存在且会红
- [ ] 事件 `verifier.completed` / `verifier.retried` 与状态一致
- [ ] 文档与测试同 PR 更新

## 输出 / 证据

变更说明 + 负向测试命令/退出码 + 状态迁移证据。

## 参考

- `docs/architecture.md`（完成判定）
- `docs/testing.md`（L0 契约测试）
- `.agents/notes/implemented/architecture/2026-11-10-l0-first.md`
