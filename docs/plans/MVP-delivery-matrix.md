# 第一版（MVP）交付映射

> 依据：[current-baseline.md §5.1](../requirements/public/current-baseline.md#L649) 的「必须实现」清单；本表只做交付映射，不改需求裁决。
> 状态口径：`done` 已实现且有负向证据；`partial` 核心已实现但产品面/恢复入口缺失；`not-started` 未开始。
> 每批结束仍按 [P0-development-plan.md](P0-development-plan.md) 停止并交审核。

## 必须实现项 → 批次 / 证据

| # | 基线必须项 | 批次 | 当前状态 | 交付落点 / 证据 |
|---|---|---|---|---|
| 1 | Pi 集成 | S1 批 0 | done | `packages/runtime-pi`；`pi-host-e2e.test.ts`、`session.test.ts`、`bridge.test.ts` |
| 2 | 1 个通用 Coding Agent | S1 批 0 | done | `packages/agent-host`；`host-adapter.test.ts`、`audit-regression*.test.ts` |
| 3 | Workspace / Session / Run | S1 批 0 | done | `event-store` + `agent-host`；`run-state.test.ts`、孤儿 Run 扫描用例 |
| 4 | 工具注册 | S1 批 0 | done | `packages/tool-registry`；`registry.test.ts` |
| 5 | **MCP** | **D3** | **done** | `packages/mcp-client`（stdio JSON-RPC 2.0 / 握手协商 / tools 分页 / 超时取消）+ 组合根 `McpToolSource`；工具按 `exec` 类进策略、每次调用审批、`tool.dispatched`/`tool.completed` 与 `recover()` 同链；证据：`mcp-client/tests/manager.test.ts`、`agent-host/tests/mcp-host.test.ts`、`mcp-e2e.test.ts`（真实服务器进程 + 真实 Pi 会话） |
| 6 | 基础 Skills | S2a 1-C | done | `packages/context-engine`；`skills.test.ts`、`host-context.test.ts` |
| 7 | Proposal 审批（含 `preconditionHash`） | S1 批 0 + D0 + D1 | done | 核心链路：`approval-service`、`host-adapter`、`proposal-store`；审批台 UI 与真实 Diff/路径展示：`apps/desktop`（D1）；`preconditionHash` 漂移拒绝见 `host-adapter.test.ts` |
| 8 | 确定性验证 | S1 批 0 + D0 | done | `packages/verifier`；`verify.test.ts`、`state-machine.test.ts`、`regression-set.test.ts` |
| 9 | 基础事件持久化与执行恢复 | S1 + D0 + D2 + D3 | done | 持久化、exec intent/unknown 恢复（`recover()`）、`resumeHostSession()` 会话恢复；`pi-host-e2e.test.ts` 覆盖重启恢复与 `resume` 缺失负向；桌面启动时 `startup()`/`recover()` 结果进入 `snapshot.recovery`，孤儿 Run 标 `interrupted`、未知执行不自动重跑（`apps/desktop/tests/bridge.test.ts`）；重启复用显式 `runId` 时不会漏扫（`session-lifecycle.test.ts`）；Session 文件按 `sessionId` 哈希分文件，跨 Session 不串历史 |
| 10 | `chat` / `task` 分层（chat 只读白名单） | S1 批 0 + D3 | done | `tool-registry` + `agent-host/chat.ts`；`chat.test.ts`；桌面 UI 提供「新会话」模式切换与对话展示（`desktop:switch-mode`），chat 只读、不进入 Verifier、不挂 MCP；`apps/desktop/tests/session-lifecycle.test.ts` |
| 11 | 审批台（多 Client 可简化，但必须有可操作入口） | D1 + D3 | done | `apps/desktop` 审批面板；`ApprovalConsole` 队列/批准/拒绝/超时/取消；MCP 审批展示服务器/工具/参数；人工验收「确认通过 / 拒绝」入口（`desktop:human`）与停止收敛；`approval-console.test.ts`、`session-lifecycle.test.ts`、Electron 冒烟截图 `poc/m0/B/D1-desktop-smoke.png`、`D3-desktop-demo.png` |
| 12 | 验证结果展示 | D1 | done | 桌面端展示 verdict / retryable / unmetItems / repairConditions；`approval-console.test.ts` 快照断言 |
| 13 | 执行隔离状态可见 | D1 | done | UI 显示 `acl` / `acl-partial` / `degraded` / `unrestricted` 与原因；`approval-console.test.ts` 断言 degraded |

## 批次定义

| 批次 | 范围 | 退出判据 |
|---|---|---|
| **D0（本轮）** | 契约分层与 `partial` 继续修复、apply 取消保护、exec 幂等/意图/恢复、token 与成本预算、拒绝审批审计、压缩引用、回归统计 | 本表第 7/8/9 项的核心证据；`pnpm test` 与门禁全绿 |
| **D1（已交付）** | `apps/desktop` 最小壳：preload、单实例锁、审批台、验证结果、隔离状态 | Electron 冒烟加载成功；批准/拒绝/超时/取消都有 UI 与队列用例 |
| **D2（已交付）** | Session 恢复、apply `wx` 锁、记账失败回滚 | `resumeHostSession` 恢复消息；并发 apply 只执行一次；记账失败恢复原文件并返回 `apply-rolled-back` |
| **D3（已交付）** | MCP 客户端 + 真实 CLI 工具接入 + 桌面会话引导与退出前任务查询 | 真实 stdio MCP 服务器进程可被发现/调用；策略、审批、事件、恢复链路均不绕过（`mcp-host` / `mcp-e2e` 负向用例）；桌面 `bridge.start()` 装配模型/MCP/上下文/会话，`before-quit` 先查活跃 Run 再退出（`apps/desktop/tests/bridge.test.ts`、Electron 冒烟） |
| **D4（阶段二）** | 完整 Proposal、Trace Replay 分级、哈希链外部可验证、容器化隔离、MCU Domain Pack | 按基线 §4.12 / §9.3，另行签收 |

## 不属于 MVP 的项

- 打包 / 签名 / 更新（M0-A1/A2/A3）与样式资产复用（M0-C）：并行工程轨道，不阻塞功能闭环。
- S2b：自研压缩管线 / 子 Agent 隔离 / 熔断器。
- 多 Run 调度 / 多 Agent / 插件市场（阶段三）。

## 签收状态（2026-11-11 第二轮复审后）

- 基线 §5.1 的 **13 项功能必须项全部交付**，且 13 项都有可操作入口：UI 同时提供 task（审批 + 验证）与 chat（只读，含对话展示）。
- 第二轮复审提出的 5 项阻断已修复并补生产入口回归：
  1. MCP 注册重复（`duplicate tool`）→ 只由组合根登记，同一注册表对同批工具幂等；桌面连续两次提交用例通过。
  2. 人工验收无入口 → `DesktopController.human()` + `desktop:human` + UI「确认通过 / 拒绝」；`abort()` 在 `awaiting_human_verification` 走 Host 取消。
  3. 启动中关闭仍发请求 → `dispose()` 追踪并等待启动/提交 Promise，Electron `before-quit`/`close` 等待清理完成。
  4. 跨 Session 混历史 → 会话文件按 `sessionId` 哈希映射到 `agent/sessions/<hash>.jsonl`。
  5. 重启漏报孤儿 Run → 启动扫描不再排除配置里的 `runId`。
- 需求文本冲突已正式裁决：[ADR-0001](../decisions/ADR-0001-storage-truth.md)（EventStore JSONL + Pi 会话文件为真源，SQLite 仅派生投影）、[ADR-0002](../decisions/ADR-0002-partial-semantics.md)（`partial` 仅在不可重试时是终态）。两份 ADR 在 MVP 范围内取代基线对应条款，下一次基线修订必须回写。
- **仍不可签收**：独立 Host 进程未落地——Host / Pi / 执行器运行在 Electron 主进程内，基线要求的进程故障隔离不成立。签收前必须裁决：实现独立 Host + RPC，或正式修订基线。
- 其余已登记边界（不是隐藏缺口）：
  - 模型配置与价目只读环境变量，无设置界面；会话模式切换会重开会话（模式在装配时固定）；
  - MCP 服务器进程不在 ACL 沙箱内、工具清单会话级固定；
  - 打包 / 签名 / 更新与样式资产复用属并行工程轨道。
