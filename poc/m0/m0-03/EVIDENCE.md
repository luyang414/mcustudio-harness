# M0-3 证据：压缩阈值/hook 可接

- 日期：2026-11-10
- 输入：`settings.compaction = { enabled, reserveTokens: 4000, keepRecentTokens: 600 }`；`contextWindow` 覆盖为 16000 以在小样本触发
- 产出：`compaction.ts`、`evidence/compaction.events.jsonl`、`evidence/disabled.events.jsonl`

## 命令与退出码

```text
pnpm exec tsx poc/m0/m0-03/compaction.ts
PASS compaction triggers at configured threshold and exposes firstKeptEntryId (26097ms)
PASS negative control: compaction disabled produces no compaction event (8525ms)
RESULT PASS
exit=0
```

## 正向结果

- `compaction_start.reason = "threshold"`（阈值触发，非手动）。
- `compaction_end.result` 含：
  - `firstKeptEntryId = 3c7a1bb7`（第一次）/ `744ec4ee`（第二次）
  - `summary` 长度 611 / 800 字符
- 两次压缩均由 Pi 内部管线完成，PoC 未实现摘要、未改消息数组。

## 负向证据

- 同一组输入、`enabled=false`：`compaction_*` 事件数为 0（上下文溢出时直接报错，不静默压缩）。
- 早期参数（`maxTokens: 512`）下，overflow 恢复连续失败：
  `Context overflow recovery failed: Summarization failed: generation hit the token cap and the summary is incomplete`
  —— 说明摘要输出预算不足会失败，且失败可观测（不会被吞掉）。

## 已知限制

- 只验证"阈值 + 开关 + 结果字段"；未验证 `keepRecentTokens` 对保留窗口的精确边界。
- 未验证 `firstKeptEntryId` 在回放侧重建（M0-7 用真实事件补）。
- 为触发压缩人为缩小 `contextWindow`；真实模型窗口 200k 时触发成本更高。
