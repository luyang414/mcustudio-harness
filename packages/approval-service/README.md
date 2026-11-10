# @agent-desktop/approval-service

`propose -> policy -> approval -> apply -> 事件` 的唯一入口。

- `propose()`：零副作用，不审批，只写 Proposal 与 `tool.proposed`。
- `apply()`：两阶段——`prepare` 只校验不记账，执行成功后才 `apply` 记账；执行失败 Proposal 保持 pending，可重试。先策略判定；`require_approval` 时发 `approval.requested`，等待外部通道，超时/拒绝/抛错一律拒绝（fail-closed），结论写 `approval.decided`。
- 批准后仍由 `ProposalStore` 重校验 `diffHash` / `preconditionHash`：不一致记 `error` 并拒绝，不落 `tool.completed`。
- 执行补偿日志：副作用前写 `intent`，成功后 `committed`，失败 `aborted`；崩溃残留由 `journal.pending()` 上报，禁止自动重试。
- 事件链：`tool.proposed → approval.requested → approval.decided → tool.dispatched → tool.completed`。

边界：不做真实文件写入/进程执行；实际 apply 由后续 Tool Executor 承担。
