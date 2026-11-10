# M0-6 证据：fork 后订阅重绑

- 日期：2026-11-10
- 输入：`createAgentSessionRuntime` + 自定义 provider；先跑一轮对话，再 `runtime.fork(userEntryId, { position: 'at' })`
- 产出：`fork.ts`、`out/events.jsonl`（50 条事件，带 `generation` 字段；模型输出长度不同会小幅波动）

## 命令与退出码

```text
pnpm exec tsx poc/m0/m0-06/fork.ts
PASS fork replaces session; rebinding restores event delivery (4718ms)
events total=51 old=0 new=51
RESULT PASS
exit=0
```

## 正向结论

- fork 后 `runtime.session` 指向新 `AgentSession`；重新订阅后收到 ≥3 条事件（实际 50 条含 turn/tool 全量）。
- 记录器 `seq` 全局连续，无缺口。

## 负向证据

- 在 fork 前对旧 session 额外挂一个计数订阅，fork 后继续对新 session 发 prompt：
  - 旧订阅增量 = 0（`staleCount === staleBaseline`）；
  - 即"沿用旧订阅"必然丢事件，必须重绑。

## 已知限制

- 只验证 `position:'at'`，未验证 `'before'` 与 `withSession` 回调。
- 未验证 fork 后扩展绑定（`bindExtensions`）重建；当前 PoC 未加载磁盘扩展。
