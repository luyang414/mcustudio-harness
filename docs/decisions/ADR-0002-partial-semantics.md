# ADR-0002：`partial` 与可重试结论的 Run 语义

- 状态：**已裁决（MVP）**；基线 §4.10.5「`partial` 是终态，重跑须新建 Run」由本 ADR 在 MVP 范围内取代，下一次基线修订必须同步。
- 日期：2026-11-11
- 相关：基线 §4.10.5、§4.10.6；`packages/verifier/src/state-machine.ts`

## 背景

基线 §4.10.5 规定：`partial` 是终态、记 `unmetItems`，重跑必须新建 Run；同一节又给出 `retryable: boolean`（注释写「partial 恒 false」）。实现里 Verifier 会返回 `retryable`，状态机在 `partial && retryable` 时回到 `running`，用同一 Run 的 attempt 预算继续修复。两者冲突：按基线，`partial` 永远不能在同一 Run 内继续；按实现，`partial` 可以在预算内修复。

## 裁决

1. **`partial` 的终态性**：`partial` 只在 `retryable === false` 时成为终态；此时记 `unmetItems`，重跑必须新建 Run。
2. **可重试结论**：Verifier 判定「主要目标未达成、但存在可修复项」时返回 `partial` + `retryable: true`；状态机回到 `running`，由 `maxAttempts` 预算约束同一 Run 内的修复轮次。每轮写 `verifier.completed` 与 `verifier.retried`，不覆盖历史。
3. **预算耗尽**：预算用尽后 `retryable` 强制为 `false`，结论落 `partial` 或 `failed`，不得无限修复。
4. **人工门禁**：`humanGate` 只作用于 `passed`（`passed → awaiting_human_verification → done/failed`）。人工不能把 `failed` / `partial` 翻成 `done`。
5. **`failed` 同规则**：`failed + retryable` 同样在预算内回到 `running`；`failed + !retryable` 是终态。

## 影响

- 同一 Run 内可能出现多条 `run.state_changed`（`awaiting_verification → running`），审计按 attempt 序列读取，不假设一次 Run 只有一轮验证。
- UI 必须展示 `retryable` 与剩余预算；`partial` 且不可重试时给出「新建任务重跑」的指引，而不是「继续修复」。
- 基线 §4.10.5 的「`partial` 是终态」与「`retryable` 恒 false」两处在下次修订时按本 ADR 改写；修订完成前，本 ADR 是唯一口径。
