# @agent-desktop/event-store

语义事件存储：每 session 一个只追加 `events.jsonl` + `index.json`。对外审计与 Trace Replay 的唯一真源。

## 保证

- 13 类语义事件白名单；未知类型直接拒绝。
- `seq` 每 session 从 1 单调递增；`(sessionId, seq)` 为复合游标。
- 每条事件带 `prevHash` 与前向 `sha256` 链，`verify()` 可定位篡改、删行、乱序。
- 只接受纯 JSON：`Date` / `BigInt` / `undefined` / 非有限数在写入前抛错。
- 半行修复：崩溃留下的未完成尾行被标记为 `truncatedTail`，下一次追加前自动截断。
- `sessionId` 白名单 `[A-Za-z0-9._-]`，阻止路径穿越。

## 边界

- 单进程同步追加；跨进程写入锁与 `fsync` 属 S2。
- 哈希链只检测意外损坏/截断/乱序，**不构成防篡改保证**（无签名）。

## 用法

```ts
const store = SemanticEventStore.open(root)
store.append('session-1', 'run.started', { runId })
store.read('session-1', { sessionId: 'session-1', seq: 0 })
recordRunState(store, 'session-1', { runId, from: 'running', to: 'awaiting_verification' })
store.verify('session-1')
```
