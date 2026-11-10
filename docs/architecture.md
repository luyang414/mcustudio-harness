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
- `ContextEngine`：上下文编排、状态栏、压缩阈值；不修改 Pi 内部消息数组。
- `ToolRegistry`：注册 `propose_*` / `apply_*` / `exec_command` / `report_completion`。
- `SkillManager` / `McpManager`：Skill 选择与 MCP 连接管理。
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
| 产品元数据 | Host SQLite | 真源在 Host |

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
                                      packages/skill-manager
                                      packages/mcp-manager
                                      packages/artifact-manager
                                      packages/model-manager
                                      packages/sandbox
                                      packages/runtime-pi ──> @earendil-works/pi-*
```

`capabilities/` 与 `infrastructure/` 按 v0.7 §4.6 在代码阶段创建；`packages/domain` 与 `packages/runtime-pi` 是 P0 的 boundary gate 占位包。
