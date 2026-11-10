# M0-8 证据：agent_before_settle 重验循环

- 日期：2026-11-10
- 输入：`agent_before_settle` + 确定性 Verifier（`result.txt` 必须精确等于 `v2`）；真实模型写文件
- 产出：`verify-loop.ts`、`evidence/{repair,exhausted}.events.jsonl`

## 命令与退出码

```text
pnpm exec tsx poc/m0/m0-08/verify-loop.ts
PASS failed verification triggers one repair attempt, then passes (6382ms)
PASS exhausted budget pauses as awaiting_user, never done (3010ms)
RESULT PASS
exit=0
```

## 正向结果

- 第 1 次 settle：函数读盘内容为 `v1` → `passed=false` → 追加 `custom_message`（repairConditions）并 `continue:true`。
- 第 2 次 settle：内容 `v2` → `passed=true` → 不再续跑，Run 置 `done`。
- 全程 `report_completion` 未参与；`done` 只由 Verifier 结论派生。

## 关键发现（必须写进 S0 设计）

- **`agent_start` 会在 continuation 时再次触发**。若宿主在 `agent_start` 重置 attempt 计数，修复循环会无限重试。
  PoC 第一版即踩中：计数被重置为 1，断言 `attempts >= 2` 失败；改为 Run 级计数后通过。
- Verifier 必须按 Run 计数，且"通过后"要有幂等守卫：`verifier.skipped` 记录重复调用。

## 负向证据

- `maxAttempts=1` + verifier 恒失败：不请求 continuation，状态停在 `awaiting_user`（不是 `done`、不是 `failed`）。
- 假成功防线：Verifier 直接读盘，模型声称完成无效。

## 已知限制

- 只验证一轮修复；未验证多轮退避与 `maxElapsedMs` / token 预算。
- (b) "通过后模型仍在生成时不重复执行" 用幂等守卫近似验证，未构造并发 settle。
