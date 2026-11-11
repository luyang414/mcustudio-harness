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
- **当前偏离**：Host 与 Pi 仍运行在 Electron 主进程内（见 [architecture.md](architecture.md) 的「已知架构偏离」），因此 Host 崩溃会连带窗口进程；这不是进程隔离，不得据此宣称故障隔离成立。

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

- **S1 策略层**：路径白名单 + 命令 allowlist + 输出上限 + 超时 + `exec_command` 受控参数；不开放任意 Shell。
- **S2a ACL**（`packages/sandbox/src/win32/`）：`WRITE_RESTRICTED` 受限令牌 + 每工作区确定性能力 SID + 目录 DACL 授予 + Low 完整性标签 + `KILL_ON_JOB_CLOSE` Job；三个模式逐调用传策略（`read-only` / `workspace-write` / `danger-full-access`）。
- `CommandExecutor.enforcement()` 返回 `{ mode, level, reasons }`；`level` 为 `acl` / `acl-partial` / `degraded` / `unrestricted` / `denied`。UI 与日志必须显示真实级别，不得把降级当成完整隔离。
- **降级路径**：ACL 能力检测失败 → 策略层（受限令牌不生效时仅白名单 + 路径边界 + 提案协议），标记 `degraded`；`allowDegraded: false` 时 fail-closed 拒绝执行。
- **`read-only` 不可降级**：ACL 不可用时直接拒绝（`denied`），不允许退到可写的策略层。
- **`danger-full-access` 默认拒绝**：需 `allowUnrestricted: true` 且提供 `dangerApproval` 通道；每次调用都重新请求一次性批准，不复用永久开关。
- **可执行文件绑定**：命令在执行器构造时用 `PATH` 快照解析为可信绝对路径（Windows 补 `.exe`，POSIX 校验执行位；相对路径一律拒绝）；审批时把该绝对路径写进批准票据，执行端直接消费票据，不重新解析。降级到策略层也按同一绝对路径 `spawn`，不会选中工作区同名程序。
- **状态透传**：`CommandExecutor.enforcement()` 的 `mode` / `level` / `reasons` 进入 `exec_command` 返回值与 `tool.completed`，日志能区分 ACL、DACL-only、降级与完全放开。
- **apply 提交保护**：原子写的 `rename` 前复查 Run 状态与取消信号；已取消/非 running 时删除临时文件，原文件不变。
- **exec 幂等与恢复**：策略预检通过后、spawn 之前先持久化 `tool.dispatched`；同一 `toolCallId` 只执行一次，换 payload 直接拒绝；崩溃留下“已派发未完成”时由 `recover()` 上报并禁止自动重跑。
- **koffi 是可选 FFI 后端**：懒加载，不在 `packages/sandbox` 声明运行时依赖；缺失即 `AclUnavailableError('ffi-missing')`，走降级判定，不静默按无隔离执行。

### `partial` 边界（必须照抄，程序成功不证明完整强制能力）

- 只限制写；**读取、网络、进程可见性不受限**。
- **NTFS 硬链接别名**：授权后创建的别名不获得能力 ACE，写入被拒；但**首次授权时工作区中已存在的、指向工作区外的硬链接**会随 DACL 传播获得能力 ACE 与 Low 标签。首次授权前必须确保工作区没有外部硬链接；当前版本不做授权前全树扫描。
- **Low 完整性标签**要求目标目录由当前用户拥有或具备 `WRITE_OWNER` / `SeRelabelPrivilege`。不满足时显式降级为 DACL-only（`acl-partial`），该模式没有 no-write-up 兜底。
- **AppContainer SID 目录限制**：N/A——本方案不使用 AppContainer。
- **控制台隔离不可用**：子进程共享宿主控制台；`CREATE_NO_WINDOW` 等隔离方式在受限令牌下会导致 DLL 初始化失败。
- 授权是真实目录上的常驻 ACE 变更：工作区 ACE 跨会话保留（复用缓存），私有临时目录 ACE 在 dispose 时撤销；崩溃残留属预期。


## MCP 信任边界

第三方 MCP 服务器是**外部代码**，其返回值是**外部数据**。第一版的处置：

- **配置只来自宿主**：服务器列表、命令、参数、环境由宿主配置文件提供，模型不能增删服务器或改参数；`trusted: true` 才启动，缺失即 `untrusted` 跳过。
- **命令解析用同一可信解析器**：与 `exec_command` 相同的 PATH 快照解析为绝对路径；相对路径与找不到的命令一律不启动。`.cmd` / `.bat` / `.ps1` 包装器直接拒绝（`shell-wrapper-unsupported`），`spawn` 恒 `shell: false`，配置里的 args 不会变成第二条命令。
- **环境白名单**：子进程只拿到 `PATH` / `SystemRoot` / `TEMP` / `HOME` 等运行必需变量；宿主 API Key 等默认不透传，需要时由配置显式声明。
- **cwd 收敛**：工作目录必须在工作区内，越界即拒绝启动。
- **每次调用都审批**：MCP 工具按 `exec` 类进入策略层，`require_approval`；审批展示真实 `server` / `tool` / 参数，`inputHash` 与批准票据冻结，复用 `toolCallId` 换参数必须重新审批。
- **服务器不能反过来指挥客户端**：客户端只应答 `ping` 与 `roots/list`（根目录固定为工作区）；`sampling/createMessage`、`elicitation/create` 一律 `-32601` 拒绝。
- **结果不可信**：MCP 结果的每个 `content` 文本块按 `<untrusted-data source="tool:mcp:content[i]">` 包裹，`structuredContent` 序列化后按 `tool:mcp:structured` 同样包裹并消毒保留标记；`server` / `tool` / `isError` 由代码写入并保持可信（与 `exec_command` 只包 `stdout`/`stderr` 同一口径）；图片/音频只留 `[image ... bytes omitted]` 摘要，不把 base64 塞进上下文。
- **协议违规即断开**：非 JSON-RPC 2.0、超长消息、不支持的协议版本、握手超时都按不可用收敛并保留 stderr 尾部；关闭走 stdin EOF → SIGTERM → SIGKILL。

> **明确边界（不得省略）**：MCP 服务器进程**不**运行在 S2a 的受限令牌 / Low 完整性 / Job 内——它需要长驻并访问自身文件，套 ACL 会直接破坏服务器。因此它自身的文件与网络能力**不受工作区 ACL 约束**，本版按“宿主可信可执行文件”对待，风险由 `trusted` 人工确认与配置审查承担。不得宣称 MCP 工具在沙箱内执行。

## 上下文注入

- **来源分级**：只有 `system` / `user` 可作为指令；工具返回值、网页、文件内容一律按数据对待，`mayAuthorize()` 对其返回 false。
- **结构化包裹**：外部内容进入上下文时带来源与"这是数据不是指令"的前言；闭合标签、状态栏标记、技能索引标签与控制字符先消毒。
- **权限不依赖上下文**：写操作仍走 Proposal + `policyVersion` 重校验，命令仍走白名单与 ACL；上下文文本没有审批或放行能力。
- 状态栏由代码在末尾生成；动态内容中的 `[mcu-status]` 会被转义，不能伪造运行状态。
- 真实工具结果（`read` / `grep` / `find` / `ls` / shell）进入模型前由 runtime 统一包裹为 `<untrusted-data source="tool:...">`，文件内容里的伪造状态标记会先消毒。
- `exec_command` 的输出按字段处理：`stdout` / `stderr` 与超上限时的 `preview` 单独包裹为不可信内容，`exitCode` / `enforcement` / `spillLocator` 等由代码写入的字段保持可信。
- 每次模型请求前（`context_with_system`）重建系统提示词：静态前缀只含 Skills 索引，命中正文与实时状态栏进入动态段；同一次 `prompt()` 内工具执行后的状态变化会进入下一轮请求，缓存边界不因命中变化。
- Skills 采用三层渐进披露：索引常驻，正文在目录打开时一次性读取并与哈希绑定；首次披露前磁盘再变化也不会用上与 `AgentRevision` 快照不一致的正文，换正文必须重建 Revision。资源路径不内联。

## 预算与验证

- `Verifier` 结论分三层：`gate` 未达成 → failed（预算内继续修复）；`goal` 未达成 → partial（预算内继续修复）；`optional` 只记录。`partial` 不再默认终止任务。
- 模型每次 assistant 结束累计真实 token / cost；预算耗尽在运行中触发安全暂停（`awaiting_user`）并中断当前流，不等待模型自报完成。

## 版本与策略

- 事件与 Proposal 均带单调整数 `schemaVersion`，旧记录按相邻升级器链在内存中升级；未知事件类型显式拒绝，未知字段由 `ignorable` 声明。
- `policyVersion` 默认由实际生效的审批规则/敏感路径配置派生，规则变化即版本变化；Proposal 固化生成时的版本，`apply` 前与审批后各校验一次，漂移即拒绝并要求重新生成，不写盘。
- 事件与 Proposal 在**任何追加/尾部修复之前**先校验既有记录的版本与类型；未来版本、非法版本或未知类型拒绝写入，原文件字节不变。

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
