# 架构

> 状态：P0 骨架（依据已批准的 v0.7 与 ADR-001）。改动 `packages/` 前先读本页。

## 四层

```text
① Desktop UI        Electron + Vue 3 + TypeScript（样式层可复用 DSH 纯 CSS/token）
② Agent Host        自研核心：会话/任务/验证/审批/事件/工具注册
③ Agent Runtime     Pi SDK（仅 packages/runtime-pi 依赖）
④ Capability        Model / MCP / Tools / Skills / FS / Terminal / KB / 外部应用
```

- `packages/domain` 不允许依赖 Pi。
- 只有 `packages/runtime-pi` 可以依赖 `@earendil-works/pi-*`。
- 任何包不得 import `@deepseek-ai/*` 运行时依赖。
- DSH 只是参考实现库，不是本项目的四层之一。

## 职责归属

| 能力 | 归属 |
|---|---|
| Agent Loop | Pi |
| 模型调用 | Pi Provider + Host 配置 |
| 对话历史 | Pi `SessionManager`（唯一真源） |
| Agent Profile / AgentRevision | Host |
| Task / Run / attempt | Host |
| SuccessContract / Verifier / RegressionSet | Host |
| Tools | Host 注册，Pi 调用 |
| MCP Server 管理 | Host |
| Skills 选择策略 / 加载 | Host 选择，Pi `ResourceLoader` 加载 |
| 执行权限 | Host Policy + 执行隔离层 |
| Trace Replay / 事件审计 | Host `EventStore` |
| 桌面样式资产 | DSH CSS 参考；Vue 组件自研 |

> 摘要版：v0.7 §4.1a 的 13 项中，Skills 选择与加载在此合并为一行；完整拆分见 P1 `docs/subsystems/`。

## Host 模块

- `AgentMgr`：Profile 编辑与 AgentRevision 快照。
- `WorkspaceMgr`：工作空间、文件范围、项目上下文、环境证据。
- `SessionMgr`：会话生命周期、分支、恢复、`revisionRef`。
- `TaskMgr` / `RunMgr`：Task 聚合、Run 状态机、attempt、后台执行。
- `Verifier`：执行 SuccessContract 的唯一批准者。
- `ContextEngine`（`packages/context-engine`）：静态前缀与缓存边界、Skills 渐进披露、代码维护的状态栏、注入三防线、`AgentRevision` 快照；不修改 Pi 内部消息数组。
- `ToolRegistry`：注册 `propose_*` / `apply_*` / `exec_command` / `report_completion`。
- `SkillManager` / `McpManager`：Skill 选择与 MCP 连接管理；MCP 客户端实现在 `packages/mcp-client`，由组合根注入。
- `PolicyEngine` / `ApprovalService` / `ProposalStore`：权限分级、审批、不可变提案。
- `EventStore`：Host 语义事件 JSONL + 索引。
- `ArtifactMgr` / `RuntimeAdapter`：交付物与运行时抽象。

## Source of Truth

| 对象 | 唯一真源 | Host 的角色 |
|---|---|---|
| 会话历史 / 消息数组 | Pi `SessionManager` | 只读投影，不复制进 Host 数据库 |
| 压缩 / 系统提示词组装 / Skills 加载 | Pi | 配阈值、提供 override、选择过滤 |
| 系统提示词内容 | Host | 经 Pi 组装 |
| 工具定义 | Host `ToolRegistry` | Pi 只消费 |
| 运行时轨迹（对外审计/回放） | Host `EventStore` 语义事件 JSONL | 唯一对外真源 |
| Pi 会话文件 | 仅用于恢复模型上下文 | 不作审计证据 |
| Session 配置版本 | Host `AgentRevision` | Session 绑定 `revisionRef` |
| 产品元数据（Profile / Pack 等） | 第一版为宿主文件，尚未落库 | 读写适配；不使用 SQLite 作为真源 |

- **SQLite 的定位（唯一口径，见 [ADR-0001](decisions/ADR-0001-storage-truth.md)）**：若后续引入 SQLite，只作为 EventStore 的**派生投影**（按事件 hash 幂等写入、可由回放重建），不是产品元数据真源；产品元数据第一版落宿主文件。基线 §4.1 的「SQLite 是产品数据真源」在 MVP 范围内由该 ADR 取代。
- 上述口径同时约束恢复与迁移：迁移以 EventStore + Pi 会话文件 + 配置文件为准，SQLite 可随时重建。

## 语义事件

第一版 13 类：`run.started`、`model.requested`、`model.responded`、`tool.proposed`、`approval.requested`、`approval.decided`、`tool.dispatched`、`tool.completed`、`verifier.completed`、`verifier.retried`、`context.compacted`、`run.state_changed`、`error`。

- `events.jsonl` 只追加；`seq` 按 session 单调递增；`(sessionId, seq)` 是复合游标。
- `run.state_changed` 只由 L0 完成状态机产生；Pi 的逐轮/排队/重试边界不构成状态迁移，按 [基线 §4.9](requirements/public/current-baseline.md#L463) 登记忽略理由。
- `context.compacted` 按 [基线 §4.9 C4](requirements/public/current-baseline.md#L458) 必含 `firstKeptEntryId` / `summaryRef` / `summaryHash` / `reason` / `trigger`，可带 `beforeTokens` / `afterTokens`；只记引用与 hash，不存摘要全文。`summaryRef` 指向 Pi 会话文件中的压缩条目。
- 哈希链第一版只检测意外损坏/截断/乱序，不构成防篡改保证。

## 完成判定

- `task` 模式：模型调用 `report_completion` → `awaiting_verification` → Verifier 三态（`passed` / `partial` / `failed`）→ `done` / `partial` / `failed`。
- Run 状态：`running` / `awaiting_approval` / `awaiting_verification` / `awaiting_human_verification` / `awaiting_user` / `done` / `partial` / `failed` / `cancelled` / `interrupted`。
- `report_completion` 只置 `awaiting_verification`，**永不直接 `done`**；自由文本不进语义事件，只留 `summaryHash`。
- Verifier 挂在 `agent_before_settle`（final actionable boundary）且只在 `awaiting_verification` 时执行；`agent_settled` 只表示空闲通知，`{ aborted: true }` 用于 `cancelled`，不能作为完成判定。
- `tool_call` 审批挂起 `running → awaiting_approval`，批准回 `running`，拒绝/超时 → `cancelled`；任何非 `running` 状态下副作用入口一律拒绝。
- 验证失败且 `retryable` 且预算未耗尽 → `running`（同一 Run 的下一 attempt，通过 continuation 携带 `repairConditions`）；一票否决 → `failed`，不重试；`partial` 是终态。
- `task` 模式模型自然停止但未调用 `report_completion` → `awaiting_user`（不验证、不判成功），受预算与空闲超时保护。
- `passed` + `humanGate` → `awaiting_human_verification` → `done` / `failed`；人工只能确认 Verifier 已通过的结论，不能把 `failed` / `partial` 翻成 `done`。
- 任意活跃态用户取消 → `cancelled`；进程崩溃/退出 → `interrupted`（启动扫描判定），不判 `done` 也不判 `failed`。
- `chat` 模式：轻量 `ChatCompletionPolicy`，不进入 Verifier；工具集只读。
- 任何 Run 状态迁移产生 `run.state_changed`。

## 安全边界

- 统一拦截点：`tool_call` 扩展钩子；`propose_*` 零副作用直接放行，`apply_*` / `exec_command` 执行前挂起审批。
- 审批后禁止 mutate；改参数必须重新生成 Proposal。
- S1 使用最小受限执行器，不开放任意 Shell；S2a 才正式移植 Windows ACL，并如实标注 `partial`。
- Electron：`contextIsolation`、renderer 无 FS/IPC 直通；Main ↔ Host 校验身份/schema/权限票据/事件序号。

## MCP 集成（D3）

MCP 由 Host 统一管理（基线 §4.6「SDK 不自动加载 CLI 内置 MCP」）；Pi 会话以 `noExtensions: true` 打开，适配层不会自行连接任何服务器。

```text
mcp 配置（宿主提供；trusted=true 才启动）
  -> McpManager.open：可信 PATH 解析命令 / 环境白名单 / cwd 收敛 / initialize 握手 / tools/list 分页
  -> ToolRegistry.register(kind: 'exec')  +  McpToolSource.tools
  -> createHostComposition：ExternalToolBinding（Pi customTools）+ approvalRequiredTools
  -> 模型 tool_call -> Pi 钩子审批（展示 server/tool/参数）-> 账本匹配 -> invokeMcp
       -> tool.dispatched(mode: 'mcp') -> tools/call -> tool.completed(ok | tool-error)
  -> 结果按 <untrusted-data> 进入模型上下文
```

- **工具名限定**：`mcp__<server>__<tool>`，小写、非法字符折叠、超 64 字符截断加哈希；与服务端工具名分开保存（审批与审计展示原始名）。冲突的工具不注册，登记 `name-collision` 诊断。
- **策略**：MCP 工具按 `exec` 类注册到**与 `PolicyEngine` 共用的同一个** `ToolRegistry`；`decide()` 返回 `require_approval`，未注册名字仍是 `unknown-tool` deny。组合根在缺共享注册表或 chat 模式下直接拒绝挂载，不静默降级。
- **审批**：`ApprovalRequest.external` 携带真实 `server/tool/arguments` 与 `inputHash`，审批展示的就是调用目标；Pi 钩子已批准则复用决策与票据，直接调用路径自行请求一次。
- **事件**：`tool.dispatched` / `tool.completed` 的 payload 带 `server`、`mcpTool`、`mode: 'mcp'`；协议/连接失败只写 `error`（`mcp-call-failed` / `mcp-call-aborted`），不写终态。
- **恢复**：`recover().unknownExecutions` 同时覆盖 `exec_command` 与 `mcp__*`；有派发无终态即“结果未知”，同一 `toolCallId` 禁止自动重跑。
- **版本**：`AgentRevision.mcpServers[].configVersion` 由连接参数与已注册工具集合派生（工具集合变化也换版本）。
- **生命周期**：`McpManager` 归 Host 所有；`close()` 走 stdin EOF → SIGTERM → SIGKILL，会话 dispose 后不得再调用。

## 中立契约与依赖方向

- `packages/runtime-contracts` 是审批、工具、上下文、状态钩子等中立契约的唯一真源；不依赖 Pi、不依赖 Host。
- `packages/runtime-pi` 只做 Pi 适配并兼容 re-export；`agent-host` / `context-engine` 直接依赖契约包，不再从 `runtime-pi` 取类型。
- `runtime-pi` 仍是唯一允许 `import '@earendil-works/pi-*'` 的包；契约包不得引入任何运行时实现。
- 新增跨层类型先判断是否属于契约包；只有 Pi 事件形状、SDK 适配细节留在 `runtime-pi`。

## 提交顺序与失败恢复

原则：**EventStore 是语义真源，Proposal/Journal 是副作用账本，Pi 会话文件是模型上下文真源**；三者不共享事务，按下列顺序提交并允许重放。

1. **apply（文件写）**：`journal.intent` → 原子写（临时文件 + rename，提交点前复查 Run 状态与取消信号）→ `ProposalStore.apply` → `journal.committed`。崩溃在 intent 与 committed 之间 → `journal.pending()` 上报，禁止自动重试。
2. **exec（命令）**：审批票据 → 策略预检 → `EventStore.tool.dispatched`（intent）→ 真正 spawn → `EventStore.tool.completed`。崩溃留下 `dispatched` 无 `completed` → `recover().unknownExecutions` 上报，禁止自动重跑；同一 `toolCallId` 只允许一次副作用。
3. **审批**：`approval.requested/decided` 由真实审批入口（`ApprovalBroker.gate`）唯一写入；`ApprovalService` 检测到外部审批后不再重复记账。
4. **Pi 会话映射**：Pi `SessionManager` 负责 transcript；语义事件只由 Host 写入。重启时以 EventStore 回放判定 Run 状态，`resumeHostSession()` 只把 Pi 会话文件用于恢复模型上下文；两边尾部不一致时不自动重放副作用，按 `interrupted` / `awaiting_user` 交人工。
5. **SQLite（后续）**：只作为 EventStore 的派生投影，按事件 hash 幂等写入；提交顺序固定为 EventStore → 投影，投影可由回放重建，反向不成立。

> `apps/desktop` 只消费 `recover()` / `startup()` 的结果，不自行推断完成态；MCP 调用按第 2 条同一规则收敛（派发前写 intent，未知结果不补终态）。

## 桌面壳与会话引导

进程边界（单实例、窗口、preload、IPC）在 `apps/desktop`，装配全部在 Host 侧：

```text
main → bridge.start()
  → readModelConfig(env)            未配置 → session=idle（不伪造 running）
  → createModelBinding              ModelRuntime + registerProvider（refreshOnCreate:false，不发网络）
  → McpManager.open（可选）          MCU_MCP_CONFIG；服务器 trusted 才启动
  → startup() / recover()           孤儿 Run → interrupted；未知执行登记，不自动重跑
  → buildSessionContext             静态前缀（含验收契约 + Skills 索引）+ AgentRevision

每次任务 → bridge.prompt(text)
  → 新建 Run：独立 runId + 新组合根（审批台/状态机/执行器）
  → attachHostSession               openHostSession（首轮新建该 Session 的文件，后续 resume）
  → 审批 / 事件 / 验证 / MCP 工具     全部复用该 Run 的组合根；verifier 由组合根注入
  → 结束后 Run 收敛（done / failed / awaiting_user / awaiting_human_verification）
  → 下一次 prompt 再开新 Run（同一 Session 的 transcript 继续）
```

- **Session 与 Run 分离**：Session 是 Pi 会话文件（transcript），Run 是一次任务。Session 文件按 `sessionId` 的 SHA-256 前缀稳定映射到 `agent/sessions/<hash>.jsonl`；同一工作区的不同 Session 不共享历史。第二次提交不再复用 `awaiting_user` 的旧 Host，旧 Run 按 `cancelled` 收敛。
- **会话模式**：`MCU_SESSION_MODE=chat|task` 在装配时固定，UI 的「新会话」通过 `desktop:switch-mode` 释放当前 bridge 后按新模式重开；chat 只读、不进入 Verifier、不挂 MCP，模型回复进入 `transcript` 展示。
- **人工验收**：`humanGate` 的 `passed` 结论停在 `awaiting_human_verification`；`desktop:human` 只在此状态下接受 `approved`（→ `done`）/ `rejected`（→ `failed`），UI 有「确认通过 / 拒绝」入口。
- **取消**：`bridge.abort()` 先 `console.cancelAll()` 撤销挂起审批；`awaiting_human_verification` / `awaiting_user` 没有在跑的模型流，直接走 Host 取消，避免“停止成功但状态不变”。
- **关闭语义**：`dispose()` 先置 `disposed`、中止在途会话，再等待启动/提交中的 Promise 收敛后释放句柄；`before-quit` 与窗口 `close` 都会 `await` 这份清理后才放行退出。
- **快照语义**：会话未建立时 `runState` 是 `idle`，不显示 `running`；`session` 给出 `idle` / `booting` / `ready` / `failed`、模式与原因；`recovery` 给出孤儿 Run 与结果未知的执行；`transcript` 只含 user/assistant 文本。
- **退出前任务查询**：`bridge.activeTasks()` 只报当前 Run 中仍在推进的状态（`running` / `awaiting_approval` / `awaiting_verification` / `awaiting_human_verification`，含 `booting` / `starting`）；`before-quit` 非空即弹窗确认，确认后先释放会话（`dispose()`）再退出。
- **失败不阻塞窗口**：模型/MCP/契约装配失败只写进 `session.status='failed'` 与 `error`，UI 仍可查看审批与隔离状态。

## 已知架构偏离（未裁决前不得宣称完整 MVP）

| 项 | 基线要求 | 当前实现 | 影响 | 处置 |
|---|---|---|---|---|
| Host 进程 | 独立 Node Host 进程，故障隔离 | Host / Pi / 执行器运行在 Electron 主进程（`apps/desktop/src/main.ts` 直接创建 bridge） | Host 或 Pi 崩溃会带走窗口；没有独立重启与限权边界 | 登记为**未达项**；D4 第一项做「独立 Host 进程 + 受控 RPC」，在此之前不宣称进程隔离 |

- 渲染进程无 Node 能力（`contextIsolation` / `sandbox` / 最小 preload）**不等于** Host 隔离：它只隔离 UI，不隔离 Host 自身故障。
- 该偏离不改变已完成的功能链（审批、事件、验证、MCP、恢复），但属于基线架构要求，签收前必须裁决：实现独立 Host，或正式修订基线。
- 需求文本的两处冲突已用 ADR 裁决，不再悬空：[ADR-0001 存储真源](decisions/ADR-0001-storage-truth.md)、[ADR-0002 `partial` 语义](decisions/ADR-0002-partial-semantics.md)。两份 ADR 在 MVP 范围内取代基线对应条款，下一次基线修订必须回写。

## 依赖图

```text
apps/desktop ──> apps/agent-host ──> packages/domain
                                      packages/runtime-contracts
                                      packages/verifier
                                      packages/event-store
                                      packages/proposal-store
                                      packages/policy-engine
                                      packages/approval-service
                                      packages/tool-registry
                                      packages/context-engine
                                      packages/mcp-client
                                      packages/skill-manager
                                      packages/artifact-manager
                                      packages/model-manager
                                      packages/sandbox
                                      packages/runtime-pi ──> @earendil-works/pi-*
```

`capabilities/` 与 `infrastructure/` 按 v0.7 §4.6 属于逻辑分层；代码阶段统一落在 `packages/`（MCP 客户端 = `packages/mcp-client`）。`packages/domain` 与 `packages/runtime-pi` 是 P0 的 boundary gate 占位包。
