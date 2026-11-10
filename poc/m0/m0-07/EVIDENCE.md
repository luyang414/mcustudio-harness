# M0-7 证据：Trace Replay（13 类事件去向）

- 日期：2026-11-10
- 输入：M0-8 修复循环 trace（140 条事件）+ M0-3 压缩 trace；纯函数回放，不调模型、不执行工具
- 产出：`replay-core.ts`（无 IO/进程依赖）、`replay.ts`、`evidence/{repair-timeline,compaction-replay,event-map}.json`

## 命令与退出码

```text
pnpm exec tsx poc/m0/m0-07/replay.ts
PASS replay core has no IO or process side effects (static check) (1ms)
PASS replay repair trace offline and rebuild state (3ms)
PASS replay compaction trace offline and rebuild visible boundary (3ms)
PASS negative: tampered payload breaks the hash chain (3ms)
PASS negative: missing line is detected as seq gap (0ms)
RESULT PASS
exit=0
```

## 回放结果

修复 trace：

```json
{ "modelCalls": 4, "toolCalls": 2, "approvals": 0, "verifierAttempts": 2,
  "verifierPassed": true, "status": "done", "compacted": null }
```

压缩 trace：

```json
{ "compacted": { "firstKeptEntryId": "d0185fd3",
  "summaryHash": "40a5f410…f16bcac" }, "status": "awaiting_user" }
```

- 压缩 trace 无 verifier 事件，状态派生为 `awaiting_user` 属预期（不是 `done`）。
- `firstKeptEntryId` + `summaryHash` 可从事件单独重建，无需摘要全文。

## 13 类事件去向

见 `evidence/event-map.json`：11 类 mapped、1 类 not-emitted（`tool.proposed`，ProposalStore 属 S0）、1 类 ignored（`error`，M0 用 `stopReason` 判定）。

## 负向证据

- 篡改一条 `verifier.completed.passed` → `verifyChain` 在**该条**下标返回断点（hash 覆盖 payload）。
- 删除第 4 行 → `seq` 缺口被检出。

## 已知限制

- 只做 Trace Replay，不做 Execution Replay。
- 哈希链只保证意外损坏/截断/乱序可检出，不防篡改（无签名）。
- `model.requested` 未进 timeline 计数（capture 未落盘到同一路径），S0 需补。
