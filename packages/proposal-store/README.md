# @agent-desktop/proposal-store

不可变 Proposal：`propose_*` 只算 diff 与前置条件，`apply_*` 执行前按哈希重校验。

## 保证

- Proposal 文件只追加、永不改写；执行/拒绝写独立 `apply.jsonl` 决策记录。
- `proposalId` 由 `sessionId + toolName + diffHash + preconditionHash + expiresAt + createdAt` 派生。
- 加载时校验 `hash`（覆盖全部字段），文件被篡改即 `corrupt`。
- `apply` 固定顺序：存在 → 未执行 → 未过期 → `diffHash` → `preconditionHash`；任一不符即拒绝并留痕。
- 前置条件：单文件 ≤8 MiB 用 `sha256(bytes)`；更大文件按 8 MiB 分块；多文件按相对路径字典序拼接后再哈希。
- 返回对象深度冻结，调用方无法就地改写已批准内容。

## 边界

- 不负责生成 diff、不读工作区之外的路径、不做审批本身（审批在 ApprovalService）。
- `preconditionHash` 的"重算"由 Host 在 apply 前完成；本包只比对传入值。
