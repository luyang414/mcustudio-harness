# M0-9 证据：崩溃恢复

- 日期：2026-11-10
- 输入：子进程写入 `run.status=running` + `proposal.status=approved` 后被 `SIGKILL`；父进程执行恢复扫描
- 产出：`child-run.ts`、`recover.ts`、`evidence/{recovery,recovery-negative}.json`

## 命令与退出码

```text
pnpm exec tsx poc/m0/m0-09/recover.ts
PASS orphan run and stale approval are detected after crash (731ms)
PASS negative: done without verifier evidence is corrected, not trusted (6ms)
RESULT PASS
exit=0
```

## 正向结果

- 崩溃后扫描：`run-crash` 由 `running` → `interrupted`（判定依据：pid 不存活）。
- 同一 Run 下已批准未执行的 proposal 由 `approved` → `invalidated`（理由：run 未完成，审批必须重新签发）。
- 恢复动作写入 `evidence/recovery.json`，含每条迁移的 reason。

## 负向证据

- 手工造一条 `status=done` 但 `verifierPassed=false` 的记录 → 扫描改为 `failed`，理由 `done without verifier.passed`。
  说明恢复扫描不会信任"自称完成"的落盘状态。

## 已知限制

- 状态用 JSON 文件模拟，未验证 SQLite 事务与 WAL 下的半写恢复。
- 只按 pid 判活；pid 复用（Windows 上可能）会误判为存活，S1 需改为进程启动时间 + 会话令牌。
- 未验证 `expiresAt` 到期后 proposal 的时钟漂移处理。
