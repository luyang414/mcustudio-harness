# 安全

> 第一版不是安全沙箱。Windows ACL 为 `partial`；UI 与文档必须如实标注。

## 威胁模型

- 模型生成的命令、文件修改、外部写、第三方 MCP 与 Extension。
- 恶意/被污染的工具返回值、网页内容、项目文件与提示注入。
- 凭据泄露、日志/事件导出中的敏感数据。
- 供应链：依赖、移植资产、字体与品牌资源。

## 信任边界

```text
Electron renderer  ──IPC──>  Main  ──>  Host  ──>  Pi  ──>  Tool executors
                                                        └─> 外部 MCP / 服务
```

- renderer 无 FS/IPC 直通；`contextIsolation` 开启，preload 最小化。
- Main ↔ Host 校验身份、schema、权限票据与事件序号。
- 第三方 Extension 第一版不加载进 Host 进程；走独立低权限子进程 + 受控 RPC。

## 不可变 Proposal 协议

```text
propose_edit（只算 diff，零副作用，不审批）
  -> ProposalStore：proposalId / diffHash / preconditionHash / expiresAt
  -> apply_edit：tool_call 拦截 -> ApprovalService
       -> 通过：重校验 preconditionHash / diffHash / 幂等 -> 执行 -> Verifier
```

- `propose_*` 不审批；审批只在 `apply_*` / `exec_command` 真正执行前挂起一次。
- 审批后禁止 mutate `event.input`；改参数必须重新生成 Proposal。
- `preconditionHash` 输入：单文件 ≤8 MiB 用 `sha256(fileBytes)`；大文件用 `sha256(size + 分块 sha256)`；多文件按相对路径字典序拼接；命令/外部写为 `null` + `preconditionKind: 'none'`。
- 超时 = 拒绝；fail-closed；审计事件提交失败则拒绝请求。

## 执行隔离

- **S1**：只读路径白名单 + 命令 allowlist + 输出上限 + 超时 + `exec_command` 受控参数；不开放任意 Shell。
- **S2a**：Windows ACL 受限令牌 + 能力 SID + Low 完整性 + DACL + `KILL_ON_JOB_CLOSE`。
- 必须标注 `partial` 边界：NTFS 硬链接别名、读取/网络不受限、AppContainer SID 目录限制、控制台隔离不可用。
- 降级路径：受限令牌 + 路径白名单 + 命令 allowlist + 提案协议，UI 显式标注「降级」。

## 凭据与隐私

- API Key 进系统凭据存储，不写入仓库或日志。
- 敏感字段采用「哈希 + 加密原文 / `payloadRef`」；不直接抹掉。
- 轨迹导出前提供审查；导出文件中的密钥为哈希/引用，经授权可还原原文。

## 供应链与许可

- DSH / Pi 为 MIT；Montserrat 字体为 SIL OFL；保留 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`。
- 禁止移植 `ui-brand-official` 与官方品牌资源；不得暗示与 DSH 的官方关系。
- 每次移植登记 `vendor-provenance.json` / `vendor-provenance.md`；`verify:vendor` 校验。

## 漏洞报告

第一版通过 `SECURITY.md` 的私密渠道报告；不要在公开 Issue 贴利用细节。产品不是安全沙箱，相关限制必须在文档与 UI 中明示。
