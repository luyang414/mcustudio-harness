# @agent-desktop/event-store

语义事件存储：每 session 一个只追加 `events.jsonl` + `index.json`。对外审计与 Trace Replay 的唯一真源。

## 保证

- 13 类语义事件白名单；未知类型直接拒绝。
- `seq` 每 session 从 1 单调递增；`(sessionId, seq)` 为复合游标。
- 每条事件带 `prevHash` 与前向 `sha256` 链，`verify()` 可定位篡改、删行、乱序。
- 只接受纯 JSON：`Date` / `BigInt` / `undefined` / 非有限数在写入前抛错。
- 半行修复：崩溃留下的未完成尾行被标记为 `truncatedTail`，下一次追加前自动截断。
- `sessionId` 白名单 `[A-Za-z0-9._-]`，并拒绝 `.` / `..` 点段，阻止路径穿越。

## 可靠性

- 跨进程 `wx` 文件锁：写入 pid 作为 owner，释放前校验归属；锁超过 30s 或持有进程已退出才清理，追加前重新读取尾事件，避免双进程 seq 冲突。
- 事件追加 `fsync`；索引先写临时文件再原子 `rename`。
- 可选 HMAC-SHA256 签名（`open(root, { signingKey })`）；`verify()` 检出 `signature mismatch`，畸形签名返回校验失败而不抛异常。

## 回放

`replaySession(store, sessionId)` 只读回放，重建时间线、`verdict`、`finalState`、审批/工具计数，不执行副作用。

## 边界

- 锁只覆盖同机文件系统；跨机共享盘不保证。
- 哈希链+签名只保证完整性与来源，不提供保密性。

## 用法

```ts
const store = SemanticEventStore.open(root)
store.append('session-1', 'run.started', { runId })
store.read('session-1', { sessionId: 'session-1', seq: 0 })
recordRunState(store, 'session-1', { runId, from: 'running', to: 'awaiting_verification' })
store.verify('session-1')
```
