# 测试政策

## 分层

| 层 | 目的 | 阶段 |
|---|---|---|
| Unit | 包内行为、边界、错误路径、并发/清理 | P0 起 |
| Contract（L0） | `SuccessContract` / Verifier / 状态机 / RegressionSet | S0 |
| Integration | Host + Pi + Tool/MCP 的真实组合 | P1 |
| Snapshot（Trace Replay） | 不调模型、不执行工具，按语义事件离线重建 | P1 |
| Packaging smoke | 真实入口/打包产物 | P2 |

## 验证世界，不验证自我报告

- E2E 必须重新读文件、重跑命令或检查外部状态；不能只断言 Agent 输出里的关键词。
- 只 Mock 昂贵或不确定的边界（LLM、网络、时钟），下游保持真实实现。
- 每条验收规则至少有一个「故意无效」的用例，证明该规则会失败。
- 测试资源在用例内创建并在 `afterEach` 释放，失败/超时也要清理。

## L0 契约测试

实现：`packages/verifier`；测试：`packages/verifier/tests/*.test.ts`。`pnpm test` 覆盖：

- `passed` / `partial` / `failed` 三态；`partial` 必带 `unmetItems`，`retryable` 恒 false；
- 一票否决（`vetoes`）立即 `failed`，不重试，即使 required 全过；
- 预算耗尽（`maxTokens` / `maxElapsedMs` / `maxCost`）→ `failed`，且不评估任何 item（spy 断言）；
- 假成功：模型 `completionReported=true` 但 `changedFiles` 为空 → `failed`；只认世界证据；
- `report_completion` 只置 `awaiting_verification`，永不直接 `done`；重复上报与错误 `contractId` 非法；
- 审批挂起：`running → awaiting_approval`；批准回 `running`，拒绝/超时 → `cancelled`；挂起期间完成上报、验证与人工批准均为非法迁移；
- 状态迁移唯一真源：每次迁移只落一条 `run.state_changed`；Pi 的逐轮/排队/重试边界不构成状态迁移（按基线 §4.9 登记忽略理由）；`task` 自然停下 → `awaiting_user`，启动扫描不误判；
- 人工门禁：`passed` 后进 `awaiting_human_verification`，批准才 `done`，拒绝 `failed`；
- 终态不可迁移；`failed + retryable` 回 `running`，非 retryable 终止；`partial` 终态；
- 取消/崩溃：活跃态 → `cancelled` / `interrupted`；
- 非法契约：空 items、重复 id、无 required、version 非法、预算非正数均 `ContractError`；
- RegressionSet：期望不符、`retryable`/`unmetItems` 不符均失败；空集合与重复 case id 抛错。

## S1 存储骨架

实现：`packages/event-store`、`packages/proposal-store`。`pnpm test` 覆盖：

- 事件：seq 单调、`(sessionId, seq)` 游标、13 类白名单、未知类型/非 JSON 值/非法 sessionId 拒绝；
- 完整性：篡改 payload 在对应下标报 `hash mismatch`、删中间行报 `seq gap`、半行尾部标记并自动修复；
- L0 接线：`transition()` 每次迁移落 `run.state_changed`，回放顺序为 `awaiting_verification → done`，`completion_reported` 不产生 `done`；
- Proposal：不可变（文件 apply 前后字节一致、返回对象深冻结）、重复执行拒绝、`diffHash`/`preconditionHash` 不符拒绝并留痕、过期优先于哈希、篡改提案文件加载即 `corrupt`；
- 前置条件：单文件内容哈希、多文件顺序无关、工作区外路径拒绝。

## S1 审批闭环

实现：`packages/tool-registry`、`packages/policy-engine`、`packages/approval-service`。`pnpm test` 覆盖：

- 注册表：重名/非法名/空描述拒绝；未注册工具 `unknown`；
- 策略：只读与 propose/completion 放行；apply/exec 必须审批；越界路径、`.env`/`.git`/`.workbuddy` 拒绝；相对路径正常放行；
- 闭环：propose 不产生 approval 事件；批准后事件链完整且 `verify()` 通过；拒绝/超时/通道抛错均不执行；审批后改 `diffHash` 被拒且无 `tool.completed`；敏感路径提案在执行前被策略拦截，不进入审批；不存在提案返回 `proposal-not-found`；
- 执行门禁：审批通过后、真实写盘前重校验 `diffHash` / `preconditionHash` / 过期；`apply` 阶段强制 `kind` 为 `apply` 或 `exec`。

## S1 执行器

实现：`packages/sandbox`。`pnpm test` 覆盖：

- unified diff：替换/新增/删除；基线不匹配、路径穿越、无 hunk、hunk 起始越界、`newStart` / `newCount` 不符均拒绝；
- `FileExecutor`：原子替换无临时文件残留；批准后文件被改 → `precondition-stale` 且不写盘；工作区外目标与目录别名拒绝；
- `CommandExecutor`：非白名单/路径穿越/内联求值/元字符拒绝；超时 SIGKILL；stdout 截断到上限并标记；
- 端到端：`propose → 审批 → 真实写盘 → Verifier passed → 状态机 done`，事件链 `tool.proposed → approval.requested → approval.decided → tool.dispatched → tool.completed → verifier.completed` 且 `verify()` 通过；审批拒绝不写盘；批准后文件被替换 → `apply-failed` 且不落 `tool.completed`。

## S1 Host 收口

实现：`packages/agent-host`：`propose → apply → complete → Verifier → 状态机` 最小组合；`recover()` 上报补偿日志残留。`pnpm test` 覆盖闭环 done、契约 `humanGate` 生效、人工批准/拒绝、取消、未执行即 complete 可重试回 running、intent 残留上报、终态拒绝再次 complete。
真实 Pi 会话（`session.prompt()`）与 Host 组合根的集成覆盖：`propose → apply → exec_command → report_completion` 跑通且重新读盘、重跑命令；`apply_edit` 与 `exec_command` 各自一整组 `approval.requested` / `approval.decided` / `tool.dispatched` / `tool.completed`，按工具逐项断言而非合计一次；`run.started` 每个 Run 一条，`model.requested` / `model.responded` 只来自 `role=assistant`；终态 `done` / 自然停下 `awaiting_user`（不产生 `verifier.*`、不扣 attempt）；审批请求带真实 diff、路径与 `command` / `args`，拒绝不写盘；非 `running` 状态下所有副作用入口被拒；只有 Host 会话文件变化时 `workspace-change` 必须失败；`chat` 会话只暴露只读工具、单一 `run.started` 且 `runState()` 返回真实终态；`AbortSignal` 真取消子进程；`failed → running` 的活跃 Run 被启动扫描收敛。

## 存储与执行加固（S1 签收范围之外）

以下能力超前于 S1 交付，不计入 S1 签收单；S2 验收时重测并补跨进程 / junction 负向用例。S1 只对「事件可回放、可校验」负责。

- **两阶段 apply**：`prepare`（只校验不记账）→ 执行 → `apply` 记账；执行失败 Proposal 保持 pending，可重试。
- **CRLF**：unified diff 归一化后应用，保持原文件换行风格。
- **Trace Replay**：`replaySession` 纯回放，重建时间线、verdict、finalState、审批/工具计数；E2E 用真实写盘事件断言 `finalState=done`、`verdict=passed`。
- **事件存储加固**：跨进程 `wx` 文件锁（owner / 存活校验，30s stale）、事件追加 `fsync`、可选 HMAC-SHA256 签名（`verify` 检出 `signature mismatch`）；双进程并发追加 seq 连续且链完整。
- **覆盖率**：阈值见 `vitest.config.ts`，实测由 `pnpm test:coverage` 输出。
- `vitest.config.ts` 限制 `maxWorkers: 6` 与 `testTimeout: 30s`：真实 Pi 会话与受限子进程测试在 16 核默认并发下会触发 worker 启动超时；只改执行并发，不改任何断言。

### 执行补偿日志

`ApplyJournal`：`intent → committed / aborted` 落盘；`pending()` 上报崩溃残留（禁止自动重试）。`pnpm test` 覆盖成功、执行失败、手工 intent 残留、幂等收尾与 `.` / `..` sessionId 拒绝。

## S2a 执行隔离（Windows ACL）

`packages/sandbox/tests/` 覆盖：受限令牌下工作区写允许、区外拒绝；路径逃逸（`..`）；授权后创建的硬链接别名；Junction / Reparse Point；文件符号链接（创建被拒时按 `EPERM` 登记为未覆盖）；孙进程继承限制；PATH / cwd 劫持（工作区放同名 `node.exe` 仍执行 PATH 中的真实程序）；读取区外允许（`partial`）；用户配置目录写入拒绝；元字符 / 内联求值拒绝；只读模式写拒绝；`acl` / `acl-partial` 状态透传、ACL 不可用时降级或拒绝、`danger-full-access` 显式开启、逐调用模式切换。

未覆盖 / N/A（按 M0-B 口径登记）：网络不受限（不测）；控制台隔离不可用；AppContainer SID 目录限制（本方案不使用 AppContainer）；无开发者模式时文件符号链接创建返回 `EPERM`；首次授权前已存在的外部硬链接会随 DACL 传播获得能力 ACE（见 [security.md](security.md) 的 `partial` 边界）。

事件与提案的 `schemaVersion` 相邻升级器链覆盖：v1 旧记录读取升级、旧文件逐字节不变、跳版本 / 非法版本 / 未知事件类型显式拒绝、`ignorable` 扩展字段；两进程并发追加的 `wx` 锁、`fsync` 与撕裂尾部修复、HMAC 篡改检出、junction 会话目录拒绝。上下文层覆盖：静态前缀两轮字节相同、时间戳/租户/模式开关只在缓存边界后、状态栏投毒、Skills 未命中不进上下文、注入样本包裹与来源分级、`AgentRevision` 快照不可变与 `revisionRef` 绑定、`policyVersion` 在审批前/审批后漂移均拒绝且不写盘；`openHostSession` 用真实 `session.prompt()` 验证上下文提供者的静态前缀、每次模型请求前刷新的状态栏（含同一次 `prompt()` 内工具执行后 running→done）、`context` 与 `spec.dynamicSuffix` 并存时不丢段、`revisionRef` 进入事件链，以及真实 `read` / `exec_command` 结果进入模型前被 `<untrusted-data>` 包裹、`exec_command` 的退出码与隔离状态保持可信、伪造状态标记被消毒；Skill 正文在目录打开时与哈希同批读取，构建 Revision 后改盘不会让披露内容偏离快照；`AgentRevision` 覆盖模型参数、提示词内容、工具 schema 版本、Skill 内容哈希、MCP 配置版本，任一变化都改变 `revisionRef`。执行端覆盖 apply 在 Run 取消/信号中止时不写盘且清理临时文件、exec 同一 `toolCallId` 只执行一次（换 payload 拒绝）、`tool.dispatched` 先于命令结束持久化、崩溃残留由 `recover()` 上报；模型 usage 累计 token/cost 并在预算耗尽时安全暂停；Pi 钩子拒绝也写 `approval.requested/decided`；压缩 `summaryRef` 指向压缩条目而非 `firstKeptEntryId`；RegressionSet 覆盖 p50/p95/mean/max、单用例指标边界与基线超标。跨平台绝对路径解析（Windows 补 `.exe`、POSIX 校验执行位、相对路径拒绝）、`read-only` 在 ACL 不可用时拒绝、`danger-full-access` 逐调用批准与拒绝、降级路径按可信绝对路径执行（工作区同名 `node.exe` 不生效）、审批展示与执行共用同一张冻结票据（复用 `toolCallId` 换 payload 必须重新审批）、Host 把模式与隔离级别写入返回值和 `tool.completed`；持久化覆盖 ProposalStore / ApplyJournal 的 junction 逃逸与 `sessionId` 校验先于 `mkdir`、冷启动与缓存命中两条路径都拒绝向未来版本日志追加且文件字节不变；`humanGate` 经 Verifier 路径进入 `awaiting_human_verification`；策略版本由实际规则派生，规则变化后旧 Proposal 在新引擎下被拒。

## MCP 客户端与集成（D3）

`packages/mcp-client/tests/` 用一个**独立进程**、按 MCP 规范实现 JSON-RPC 2.0 分帧的服务器（`tests/fixtures/stdio-server.mjs`）验证协议与失败路径。该夹具是仓库内实现的规范兼容服务器，**不是**第三方包；第三方服务器的接入方式见本节末尾。

- 协议层：请求/通知/响应区分、非法 JSON、缺 `jsonrpc`、非法 id、错误对象缺字段、分片与 CRLF、超长未换行消息、关闭时残留半条消息。
- 发现：`tools/list` 分页（cursor）合并、注释字段透传、工具名限定与超长截断唯一性、`maxTools` 截断与 `tool-limit` 诊断。
- 调用：文本/结构化结果、工具级 `isError`、图片与 resource 只留摘要（结果里不出现 base64）、服务器反向 `ping` 由客户端应答、`sampling/createMessage` 被 `-32601` 拒绝。
- 失败：请求超时（并发送 `notifications/cancelled`）、取消信号中止在途调用、服务器崩溃后连接关闭且后续调用 `not-connected`、命令不在可信 PATH、`.cmd` 包装器被拒、cwd 越界、`trusted: false` 不启动、`enabled: false` 不启动、进程启动即退出（保留 stderr 证据）、stdout 非 JSON、协议版本不支持、握手超时、`close()` 后拒绝新调用。

`packages/agent-host/tests/mcp-*.test.ts` 验证 Host 侧闭环：

- `mcp-host.test.ts`：MCP 工具按 `exec` 类进入**同一个** `ToolRegistry`（策略判定 `require_approval`，未注册名字仍 `unknown-tool`）；chat 模式与缺共享注册表都被拒绝；审批拒绝不派发；工具级错误记 `tool-error`；连接失败只写 `error(mcp-call-failed)` 且 `recover()` 列出未知、同 id 不重试；取消记 `mcp-call-aborted`；同 `toolCallId` 幂等且换 payload 拒绝；健康状态与 `configVersion` 透出。
- `mcp-e2e.test.ts`：真实服务器进程 + 真实 Pi 会话（离线 provider）。模型调用 `mcp__fixture__echo` → 审批展示 `{server, tool, arguments}` → 服务器进程**自己落盘**记录被调用 → 事件链 `approval.requested/decided` + `tool.dispatched(mode: mcp)` + `tool.completed(ok)` → 结果按 `<untrusted-data>` 进入下一轮请求；拒绝路径下服务器完全没被调用，也不产生派发事件。

接入第三方服务器：把配置里的 `command` 写成解释器 + 脚本（例如 `node /abs/path/server.js`），或在 POSIX 上指向可执行文件；Windows 上 `.cmd` 包装器（`npx`）会被拒绝，请改用 `node <script>`。`trusted: true` 需人工确认后再写。第三方服务器若使用较新的协议版本或额外能力，会按 `unsupported-protocol-version` / `initialize-failed` 显式拒绝，不会静默降级。

## 交付缺口（按 MVP 必需 / 后续增强分开）

第一版「必须实现」的逐项交付映射见 [MVP-delivery-matrix](plans/MVP-delivery-matrix.md)。以下缺口**不能**再笼统归入“后续增强”。

### MVP 必需但尚未交付

- 功能项无缺口：基线 §5.1 的 13 项全部有交付落点；UI 同时提供 task（审批 + 验证）与 chat（只读）两种会话，模型回复进入 `transcript`。
- **但不可签收**：独立 Host 进程未落地（Host/Pi 与 Electron 主进程同进程），基线要求的进程故障隔离不成立；见 [architecture.md](architecture.md) 的「已知架构偏离」。
- 需求文本冲突已裁决：[ADR-0001](decisions/ADR-0001-storage-truth.md)（SQLite 仅派生投影）、[ADR-0002](decisions/ADR-0002-partial-semantics.md)（`partial` 仅不可重试时终态）；两份 ADR 在 MVP 范围内取代基线对应条款。

### 已交付但边界需保持可见

- MCP 服务器进程不在 ACL 沙箱内（见 [security.md](security.md) 的 MCP 信任边界）；`trusted` 是人工闸口，不是技术沙箱。
- MCP 工具清单在会话打开前发现并固定；服务器 `tools/list_changed` 只登记，不热更新（需重开会话）。
- exec 幂等与崩溃恢复：执行前持久化 `tool.dispatched`；同一 `toolCallId` 只执行一次；已派发未终态由 `recover()` 持续上报，禁止自动重跑。
- 桌面审批台：`ApprovalConsole` 队列 + `createDesktopController` 快照（runState / enforcement / verification / changedFiles / mcp）；批准、拒绝、超时、取消均有用例；Electron 壳 preload/单实例/隔离配置通过冒烟（`poc/m0/B/D1-desktop-smoke.png`）。
- 桌面任务输入有界面的「任务」卡片（`desktop:prompt` / `desktop:abort` IPC）与 `MCU_TASK_PROMPT` 两个入口；会话未就绪时返回 false 并提示。模型配置仍只读环境变量，没有设置界面。
- Session 恢复：`resumeHostSession()` / `openHostSession({ resume: true })` 从 Pi 会话文件恢复消息与上下文，文件缺失直接报错；apply 使用 `wx` 锁串行化，残留锁由 journal pending 上报。
- apply 记账失败回滚：副作用落地后 `ProposalStore.apply` 失败时，`setRollback` 恢复原文件并返回 `apply-rolled-back`；回滚失败单独记 `rollback-failed`。
- ACL 授权前不做工作区硬链接全树扫描；首次授权前已存在的外部硬链接风险已在 [security.md](security.md) 登记为 `partial`。
- 跨机共享盘锁（单机 `wx` 锁 / `fsync` / HMAC 已有跨进程与 junction 负向用例）、事件保密性、Proposal 与真实 diff 生成联动。

### 并行工程轨道（不阻塞功能闭环）

- 打包 / 签名 / 更新（M0-A1/A2/A3）与样式资产复用（M0-C）。

批 0 的任务拆分与批次门禁见 [S1-closure-and-S2a-plan](plans/S1-closure-and-S2a-plan.md)；签收结论见 [s1-review-verdict](../.agents/notes/implemented/process/2026-11-10-s1-review-verdict.md)。

## 桌面桥与会话引导（D3 收尾）

`apps/desktop/tests/bridge.test.ts` 用离线 provider 装配**真实 Pi 会话**，覆盖：

- 没有模型配置时进入 `idle`（`reason: model-not-configured`），Run 不伪装成 running，`activeTasks()` 为空；
- 只配一半模型变量直接报错（`MCU_MODEL_PROVIDER` / `MCU_MODEL_ID` 必须成对）；
- 装配失败（如 contract 不是合法 JSON）只体现在快照 `session.status='failed'`，不阻塞开窗；
- 真实装配后 `session.status='ready'`、`revisionRef` 落盘、`prompt` 在途时 `activeTasks()` 能看见 running，模型自然停下后收敛到 `awaiting_user`，`activeTasks()` 归空；
- 启动恢复：上次遗留的孤儿 Run 被标记 `interrupted`，`tool.dispatched` 无终态的执行进入 `snapshot.recovery.unknownExecutions`，两者都不自动重跑。

Electron 冒烟（`env -u ELECTRON_RUN_AS_NODE MCU_DESKTOP_SMOKE=1 ... npx electron apps/desktop`）：

- 演示模式：`SMOKE_READY` / `SMOKE_PRELOAD object` / `SMOKE_DECIDE true 0` / `SMOKE_PROMPT false`，截图 `poc/m0/B/D3-desktop-demo.png`；状态卡显示 `Run running`、`会话 未启动`、`MCP 未配置`，并渲染「任务」输入卡片。
- 工作区模式（无模型）：`SMOKE_READY` / `SMOKE_PRELOAD object` / `SMOKE_DECIDE false 0` / `SMOKE_PROMPT false`，截图 `poc/m0/B/D3-desktop-workspace-idle.png`；状态卡显示 `Run idle`、`会话 未启动`、`隔离 workspace-write · 已拒绝`（原因：会话尚未启动）。
- 退出前任务查询在两处执行：`before-quit` 与窗口 `close`（Windows 上通常由关窗触发）。`activeTasks()` 非空且窗口可问时弹窗确认，确认后才释放会话退出；无任务或窗口已销毁时直接放行（不得阻塞退出）。判定与文案由 `quit-guard.test.ts` 覆盖：无任务不打扰、有任务且可问才确认、提示包含 runId/状态与“未知结果不自动重试”。

## 生产入口回归（2026-11-11 复审后新增）

`apps/desktop/tests/session-lifecycle.test.ts` 用离线 provider 装配真实 Pi 会话，覆盖生产入口整链：

- **任务 → 验证 → 终态**：模型调用 `report_completion` → `verifier.completed` 出现且 `verdict=passed` → `run.state_changed(to=done)`；不再停在 `awaiting_verification`。
- **MCP 连续提交**：配置真实 stdio 服务器后，第一次与第二次提交都能通过审批并调用 MCP（注册表只在组合根登记一次，第二次 Run 不出现 `duplicate tool`）；每次 `tool.dispatched` 一条，模型请求数 > 0。
- **人工验收**：`humanGate` + `passed` → `awaiting_human_verification`；`human('approved')` → `done`，`human('rejected')` → `failed`，终态后再次调用返回 false；此阶段 `prompt` 被拒，`abort()` 收敛为 `cancelled` 且下一轮可开新 Run。
- **任务 → 审批 → 执行 → 终态**：`exec_command` 在审批台显示真实命令，批准后工作区脚本真实执行（`tool.dispatched` + `tool.completed(status=applied, exitCode=0)`），随后收敛 `awaiting_user`。
- **再次提交**：第二轮开启新 Run（`run-1` → `run-1-r2`），旧 Run 收敛 `cancelled`，两次 `run.started`，第二轮请求带上同一 Session 的历史（resume）。
- **取消**：`abort()` 撤销挂起审批、清空 `pending`、任务 Promise 结束、`activeTasks()` 归空。
- **关闭与隔离**：提交在打开 Run 途中 `dispose()` → 返回后模型请求数为 0、`activeTasks()` 归空；同一工作区用 `alpha` / `beta` 两个 `sessionId` 打开时，`beta` 的首个请求不含 `alpha` 的内容，`agent/sessions/` 下有两份文件；重启复用显式 `runId` 时，上次 `awaiting_approval` 的 Run 被标 `interrupted`，新任务再写一条 `run.started`。
- **chat 模式**：`MCU_SESSION_MODE=chat`（或 UI「新会话」）不进入 Verifier，静待提示词为只读、不出现 `report_completion` / `propose_edit`，模型回复进入 `transcript`；chat 配 MCP 直接装配失败。
- **上下文**：静态前缀含 `Contract: <id>`、验收项与 `report_completion` 调用说明；`.agents/skills` 存在时索引进前缀（正文不内联），Revision 记录 `skills` / `tools` / `systemPrompt`。
- **成本预算**：模型无价目 + 契约 `maxCost` → 装配失败（`cost budget requires model pricing`）；配置 `MCU_MODEL_PRICE_*` 后可通过。

`packages/agent-host/tests/concurrency-guard.test.ts`：

- exec / MCP 同一 `toolCallId` 并发进入，只产生一次副作用（另一次返回 `already in progress`），`tool.dispatched` 只有一条。
- MCP 审批等待期间 `host.cancel()`，之后批准也不再调用外部源、不写派发事件。

`packages/runtime-pi/tests/compaction-real.test.ts`：

- 用 Pi 自己的自动压缩入口触发真实压缩（真实写入会话文件与 `compaction_start/end`），`context.compacted.summaryRef` 指向文件里**最后**一个压缩条目；连续两次压缩不会复用旧条目 id。
- `findLastCompactionEntryId` 覆盖尾部查找、无条目、文件不存在。

`packages/runtime-pi/tests/model.test.ts` 覆盖价目解析（四项必须成对）、价目注册与 `costKnown`；`external-tools.test.ts` 覆盖 `structuredContent` 包裹与保留标记消毒。

## Trace Replay（P1）

- 只做 Trace Replay：不调用模型、不执行工具，按已记录语义事件重建时间线。
- `context.compacted` 必须能用 `firstKeptEntryId` / `summaryRef` / `summaryHash` / `reason` / `trigger` 重建压缩后模型可见上下文边界；`summaryRef` 指向 Pi 会话文件中的压缩条目。
- 不做 Execution Replay；不承诺重新执行得到相同结果。

## 覆盖率

- 阈值由 `vitest.config.ts` 定义；`pnpm test:coverage` 输出实测值。
- 整体覆盖率只升不降（ratchet）；覆盖率是必要条件，不是行为正确性的充分证据。

## P0 门禁证据

每个 P0 gate 的负向测试（命令、退出码、日志/截图）记录在本节，GitHub 远端接入后同步到 PR 的 Testing 部分。

| Gate | 负向测试 | 结果 |
|---|---|---|
| `pnpm lint` | 临时文件写语法错误 `const x = ;` → exit 1；删除后 clean run exit 0 | ✅ 2026-11-10 |
| `pnpm typecheck` | 临时文件写 `const notAString: string = 1` → exit 1；删除后 clean run exit 0 | ✅ 2026-11-10 |
| `pnpm test` | 临时测试 `expect(1).toBe(2)` → exit 1；删除后 clean run exit 0 | ✅ 2026-11-10 |
| `pnpm build` | 同类型错误 fixture → exit 1；删除后 clean run exit 0 | ✅ 2026-11-10 |
| `pnpm verify:boundaries` | 在 `packages/domain/src/__boundary_fixture__.ts` 写入 `import '@earendil-works/pi-coding-agent'` → exit 2；删除后 clean run → exit 0 | ✅ 2026-11-10 |
| `pnpm verify:vendor` | 删除 `vendor-provenance.json` DSH-001 的 `sourceCommit` → exit 1；恢复后 clean run exit 0 | ✅ 2026-11-10 |
| `pnpm verify:agent-notes` | `proposed/process` 写 `Status: implemented` → exit 1；`archived/process` 写 `Status: implemented` → 通过；`rejected/process` 无理由 → exit 1 | ✅ 2026-11-10 |
| `pnpm verify:docs` | `docs/README.md` 追加断链 → exit 1；`public-manifest` 加入 `docs/requirements/archive/private-test.md` → exit 1；移出 `docs/security.md` → exit 1（required public file missing）；private archive 断链不扫描 | ✅ 2026-11-10 |
| `pnpm verify:secrets` | 未跟踪文件不扫描（`.env` 创建被本机安全策略阻止，用普通未跟踪文件验证）→ exit 0；`git add` 后 fake `sk-...` → exit 1；删除并 reset 后 clean run exit 0 | ✅ 2026-11-10 |

### 本轮复现日志（摘要）

```text
verify:docs  + docs/README.md broken link        -> exit 1, "broken relative link missing-public-file.md"
verify:docs  + public-manifest private path      -> exit 1, "private path must not be in public-manifest"
verify:docs  + remove docs/security.md           -> exit 1, "required public file is missing"
verify:agent-notes + wrong lifecycle status      -> exit 1, "Status does not match proposed"
verify:agent-notes + rejected without reason     -> exit 1, "rejected note must carry a non-empty reason"
verify:vendor + missing sourceCommit             -> exit 1, "DSH-001: missing sourceCommit"
verify:secrets + tracked fake ghp_ token         -> exit 1, "GITHUB_TOKEN"
verify:secrets + untracked file                  -> exit 0
```

## M0 PoC 证据索引（2026-11-10）

明细（命令、退出码、原始日志、已知限制）一律在 `poc/m0/<项>/EVIDENCE.md`；本表只做索引。全部 PoC 位于 `poc/`，不属于产品代码，M0 审核后按裁决删除。

| 项 | 结论 | 证据 |
|---|---|---|
| M0-0 harness + 真实模型 | pass | `poc/m0/harness/EVIDENCE.md` |
| M0-1 三场景 / 默认行为干扰 | pass | `poc/m0/m0-01/EVIDENCE.md`、`interference.md` |
| M0-2 前缀字节稳定 | pass | `poc/m0/m0-02/EVIDENCE.md` |
| M0-3 压缩阈值可接 | pass | `poc/m0/m0-03/EVIDENCE.md` |
| M0-4 工具白名单 / 自定义工具 | pass（无需 patch） | `poc/m0/m0-04/EVIDENCE.md` |
| M0-5 审批 5 类 + 审批后 mutate | pass | `poc/m0/m0-05/EVIDENCE.md` |
| M0-6 fork 后订阅重绑 | pass | `poc/m0/m0-06/EVIDENCE.md` |
| M0-7 Trace Replay / 13 类去向 | pass | `poc/m0/m0-07/EVIDENCE.md` |
| M0-8 重验循环 / 预算耗尽 | pass | `poc/m0/m0-08/EVIDENCE.md` |
| M0-9 崩溃恢复 | pass | `poc/m0/m0-09/EVIDENCE.md` |
| M0-10 最小受限执行器 | pass（策略层，非沙箱） | `poc/m0/m0-10/EVIDENCE.md` |
| M0-A1 `:dir` 打包 | pass | `poc/m0/A1/EVIDENCE.md` |
| M0-A2 NSIS 安装/卸载 | partial：卸载残留开始菜单快捷方式 | `poc/m0/A2/EVIDENCE.md` |
| M0-A3 签名 / 时间戳 / 差分 | partial：签名与时间戳通过；差分量 = 100%（NSIS 固实压缩） | `poc/m0/A3/EVIDENCE.md` |
| M0-B Windows ACL | partial：DACL + 受限令牌 6 用例通过；Low 完整性标签因缺 `SeRelabelPrivilege` 未验证 | `poc/m0/B/EVIDENCE.md` |
| M0-C 样式资产复用 | pass | `poc/m0/C/EVIDENCE.md` |

M0 期间发现的两个 S0 设计红线（已在对应证据里标注）：

- `agent_start` 在 continuation 时会再次触发；Verifier 预算与 attempt 计数必须按 Run 计，否则修复循环不收敛（M0-8）。
- `tool_call` 钩子内 `event.input` 可变；审批通过后必须在执行前按 payload 哈希重校验，否则"审 A 执行 B"（M0-5）。

## B8 5 分钟 Agent 演练

2026-11-10 记录：

1. 从 `AGENTS.md` 定位到 `docs/requirements/README.md`、`docs/architecture.md`、`docs/development.md`、`docs/testing.md`。
2. 按 `docs/development.md` 执行 `pnpm typecheck`（包含 `typecheck:scripts`）与 `pnpm test`，均 exit 0。
3. 按 `mcu-pr-description` 模板写出 Motivation / Changes / Testing / Checklist / AI Usage 五段骨架并回读。
4. 总耗时约 4 分钟，无阻塞。
