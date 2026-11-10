# M0-5 证据：tool_call 审批集成（5 类 + 1 负向）

- 日期：2026-11-10
- 输入：`tool_call` 扩展钩子 + 进程内审批服务（挂起/批准/拒绝/超时/取消）；真实模型驱动 `apply_edit`
- 产出：`approval.ts`、`evidence/{approve,deny,timeout,abort,concurrent,mutate}.events.jsonl`

## 命令与退出码

```text
pnpm exec tsx poc/m0/m0-05/approval.ts
PASS approve: single approval, exact payload written (3609ms)
PASS deny: tool blocked, no file written (3808ms)
PASS timeout: pending approval expires as denial (4248ms)
PASS abort: run aborted while approval pending (2195ms)
PASS concurrent siblings: two approvals, no overlap, both applied (3702ms)
PASS negative: post-approval input mutation is rejected (4207ms)
RESULT PASS
exit=0
```

## 五类证据

| 场景 | 观察 | 证据文件 |
|---|---|---|
| 挂起→批准 | 1 条 `approval.requested` + 1 条 `approval.decided(approved)`；`a.txt` 内容严格等于 `hello` | `approve.events.jsonl` |
| 拒绝 | `tool_call` 返回 `{block:true}`；`b.txt` 不存在 | `deny.events.jsonl` |
| 超时 200ms | 决策记为 `timeout`；`c.txt` 不存在（超时=拒绝，fail-closed） | `timeout.events.jsonl` |
| 取消 | 挂起期间 `session.abort()`；`agent_settled.aborted=true`；`d.txt` 不存在 | `abort.events.jsonl` |
| 并发 sibling | 同一 turn 两次 `apply_edit` → 2 条请求，第二条 `at` ≥ 第一条 `decidedAt`（串行）；两文件均写入 | `concurrent.events.jsonl` |

## 负向证据（审批后 mutate）

- 第二个 `tool_call` 处理器在批准后改写 `event.input.content`；
- `apply_edit` 执行前重算 `sha256(input)`，与批准时快照不一致 → 抛错，`f.txt` 未写入；
- 事件流含 `mutated after approval` 错误文本（`mutate.events.jsonl`）。

## 结论

- Pi 的 `tool_call` 钩子可以在执行前挂起任意时长；`{block:true}` 即拒绝。
- **钩子内 `event.input` 可变**，宿主必须在执行前按 `approvalId` 重校验 payload 哈希，否则"审批 A 执行 B"。

## 已知限制

- 审批服务为进程内 stub，未验证跨进程 IPC、票据签名与持久化。
- 并发只验证两个 sibling；未验证不同 tool 的交叉并发与队列上限。
