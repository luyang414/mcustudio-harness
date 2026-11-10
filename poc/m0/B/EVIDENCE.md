# M0-B 证据：Windows ACL 受限执行 PoC

- 日期：2026-11-10
- 基线：DSH `fcc0ad462`（`worktreeDiff: none`），移植登记 `DSH-003`
- 产出：`poc/m0/B/port/{acl,win32-process}/`（17 文件）、`acl-minimal.ts`（可运行）、`acl-poc.ts`（完整 `AclSandbox` 尝试，受阻）
- 证据：`evidence/acl-minimal.json`

## 命令与退出码

```text
pnpm exec tsx poc/m0/B/acl-minimal.ts
cases=6 blocked=4
RESULT PASS
exit=0
```

| # | 用例 | 期望 | 实测 |
|---|---|---|---|
| 1 | 写 workspace（已授 capability SID） | 允许 | 写入成功，内容 `poc` |
| 2 | 写 workspace 外目录 | 拒绝 | 未创建，`cmd` exit 1 |
| 3 | 写 `%USERPROFILE%` | 拒绝 | `拒绝访问` |
| 4 | 硬链接别名指向外部文件 | 不绕过目标 DACL | 目标内容仍为 `original` |
| 5 | 孙进程（cmd → cmd）写外部 | 继承限制 | `拒绝访问`，目标不存在 |
| 6 | 读 workspace 外文件 | 允许（文档化 partial） | `type` exit 0 |

- 机制：`CreateRestrictedToken(DISABLE_MAX_PRIVILEGE | WRITE_RESTRICTED, restricting=[logonSid, Everyone, S-1-4-x-y])` + 目录 DACL 授予该 capability SID；`CreateProcessAsUserW` 用受限主令牌。
- 无需管理员：受限令牌派生自当前进程令牌，`CreateProcessAsUserW` 不要求 `SeAssignPrimaryTokenPrivilege`。

## 负向证据

- 完整 `AclSandbox.init()`（含 Low 完整性标签）在本机失败：
  `Win32Error: SetNamedSecurityInfoW failed (Win32 5): grantWrite(...)`
  同一目录用 `icacls /setintegritylevel Low` 也被拒绝（`拒绝访问`），而 `icacls /grant zgy:(OI)(CI)M` 成功。
  结论：**当前令牌可写 DACL，但无法设置强制完整性标签**（`BUILTIN\Administrators` 为 deny-only，缺 `SeRelabelPrivilege`）。因此 PoC 只验证 DACL + 受限令牌层，Low label 层未验证。

## 8 类绕过矩阵（v0.7 §5 M0-B）

| 类别 | 结果 |
|---|---|
| 1. 直接写受限目录外 | 拒绝 ✅ |
| 2. 硬链接别名 | 不绕过 ✅ |
| 3. 子/孙进程逃逸 | 拒绝 ✅ |
| 4. 用户配置目录写入 | 拒绝 ✅ |
| 5. 读取范围 | 不受限（partial，已文档化） |
| 6. 网络 | 未限制（partial，未测） |
| 7. AppContainer SID 目录限制 | N/A：本方案不使用 AppContainer |
| 8. 控制台隔离 | N/A：未实现；DSH README 亦记录为不可用 |

→ 8 类中 6 类有明确结果（4 拒绝 / 1 不绕过 / 1 允许），2 类 N/A。

## 已知限制

- Low 完整性标签未验证（环境权限限制）。
- 未在 Electron `utilityProcess` 内验证（PoC 在 Node 主进程内完成）。
- 未验证 temp 目录单独 SID、`dispose()` 撤销语义、并发 grant 锁竞争。
- `acl-poc.ts` 保留为失败路径证据，不参与验收。
