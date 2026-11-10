# @agent-desktop/agent-host

S1 Host 最小组合层：把 `tool-registry` / `policy-engine` / `proposal-store` / `approval-service` / `sandbox` / `event-store` / `verifier` 串成一个 Run。

- `propose / apply`：委托审批服务；`onApply` 负责真实写盘或命令。
- `complete(contract, ctx)`：`report_completion` → Verifier → 状态机；`passed` 才 `done`，`partial` 终态，`failed+retryable` 回 `running`。
- `human(approved|rejected)`：人工门禁出口。
- `recover()`：返回执行日志中未收尾的 Proposal，禁止自动重试。
- 每次状态迁移写 `run.state_changed`，`replaySession` 可重建终态。

边界：不包含 Pi runtime、UI、CLI；不实现 ACL 隔离（S2a）。
