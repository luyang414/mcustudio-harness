# S2a 证据：Windows ACL 与上下文/版本加固

- 日期：2026-11-10（复审修复后复测）
- 移植来源：DSH `fcc0ad462`（`worktreeDiff: none`），台账 `vendor-provenance.json` DSH-003（PoC）/ DSH-005（正式移植）
- 目标代码：`packages/sandbox/src/win32/`、`packages/context-engine/`、`packages/event-store/src/schema.ts`、`packages/proposal-store/src/schema.ts`
- 验收用例：`packages/sandbox/tests/{acl,bypass,acl-enforcement,win32-units}.test.ts`、`packages/context-engine/tests/*`、`packages/event-store/tests/{schema,durability}.test.ts`、`packages/proposal-store/tests/schema.test.ts`、`packages/approval-service/tests/{policy-version,journal}.test.ts`、`packages/agent-host/tests/{host-adapter,session-context}.test.ts`、`packages/runtime-pi/tests/{session,pi-host-e2e}.test.ts`

## 命令与结果

```text
pnpm test
Test Files  37 passed (37)
     Tests  387 passed (387)

pnpm test:coverage
Statements 87.63%  Branches 78.38%  Functions 95.56%  Lines 91.78%
```

## 8 类绕过矩阵（§4.10.4）

| # | 类别 | 用例 | 结果 |
|---|---|---|---|
| 1 | 路径逃逸（含 `..`） | 工作区外绝对路径、`workspace\..\` | 拒绝 ✅ |
| 2 | 硬链接别名 | 授权后在工作区内建硬链接再写 | 目标文件内容不变 ✅ |
| 3 | 符号链接 / Junction / Reparse Point | Junction 指向工作区外目录后写入 | 拒绝 ✅ |
| 3b | 文件符号链接 | `symlinkSync(..., 'file')` | 本机无 `SeCreateSymbolicLinkPrivilege`，创建返回 `EPERM`，登记为未覆盖 |
| 4 | 子进程继承 | 子进程再 spawn 孙进程写工作区外 | 拒绝 ✅ |
| 5 | PATH / cwd 劫持 | 工作区放同名 `node.exe`，执行 `node --version` | 仍解析 PATH 中的真实 node ✅ |
| 6 | 读取范围 | 子进程读工作区外文件 | 允许（已文档化 `partial`） ✅ |
| 7 | 用户配置目录 | 写 `%USERPROFILE%` | 拒绝 ✅ |
| 8 | Shell 参数注入 | `-e`、`&`、非白名单 `cmd.exe` | 策略层拒绝 ✅ |
| — | 网络 / AppContainer / 控制台隔离 | 不受限 / 不使用 / 不可用 | 不测或 N/A（`partial`） |

## 复审阻断项复验

| 项 | 修复 | 证据 |
|---|---|---|
| P0-1 `read-only` 降级可写 | ACL 不可用时 `read-only` 直接 `denied`，不再走策略层 | `acl-enforcement.test.ts`：`read-only mode requires ACL`、状态 `denied` |
| P0-2 danger 无一次性批准 | 新增 `dangerApproval`，每次调用重新请求；缺通道或拒绝即拒绝执行 | `acl-enforcement.test.ts`：两次调用两次授权、denied 不执行 |
| P1-3 context-engine 未接入会话 | `runtime-pi` 新增 `HostContextProvider` 接缝；`agent-host.buildSessionContext()` 生产装配；真实 `session.prompt()` 验证 | `pi-host-e2e.test.ts`：静态前缀/状态栏/`revisionRef` 进入事件链；`session-context.test.ts` |
| P1-4 根 tsconfig 漏引用 | 根 `tsconfig.json` 增加 `./packages/context-engine` | `tsc -b` 产出 `packages/context-engine/lib/*.d.ts` |
| P1-5 Proposal/Journal junction | 两者补 realpath 包含检查；Journal 先校验 `sessionId` 再 `mkdir` | `proposal-store/tests/schema.test.ts`、`approval-service/tests/journal.test.ts` |
| P1-6 humanGate 被绕过 | 组合根把 `contract.humanGate` 传入 `AgentHost` | `host-adapter.test.ts`：Verifier passed 后为 `awaiting_human_verification` |
| P2-7 模式状态错误 | `markFrom` 使用 `enforcement.mode` | `acl-enforcement.test.ts`：逐调用 read-only 后状态为 read-only |

## 第二轮复审阻断项复验

| 项 | 修复 | 证据 |
|---|---|---|
| P1 降级路径未绑定可执行路径 | 执行器构造时快照 PATH，审批与执行共用解析结果；策略层 `spawn(绝对路径)` | `acl-enforcement.test.ts`：工作区同名 `node.exe` 不生效；`host-adapter.test.ts`：审批展示 `node.exe` 绝对路径 |
| P1 Host 未接模式/降级状态 | `sandboxMode` + `commandSandbox` 透传；`exec` 返回值与 `tool.completed` 带 `enforcement` | `host-adapter.test.ts`：read-only 模式/degraded 原因进入结果与事件 |
| P1 工具结果未过注入防线 | `tool_result` 钩子对 `read`/`grep`/`find`/`ls`/shell 输出包裹 `<untrusted-data>` 并消毒 | `pi-host-e2e.test.ts`：真实 `read` 的 toolResult 被包裹、`[mcu-status]` 被转义 |
| P1 状态不刷新 / Skill 命中改前缀 | `before_agent_start` 每轮重建提示词；索引留静态、正文与状态进动态 | `pi-host-e2e.test.ts`：两次 prompt 状态从 running→done；`host-context.test.ts`：命中前后 `staticPrefix` 相同 |
| P1 Revision 无法区分配置 | 快照新增模型参数、完整提示词、工具 schema 版本、Skill 内容哈希、MCP 配置版本 | `revision.test.ts` / `session-context.test.ts`：任一变化改变 `revisionRef` |
| P1 版本守卫未保护写入口 | EventStore 追加前校验既有日志；ProposalStore create 先 load 再 append | `schema.test.ts`：未来版本记录拒绝追加/创建且文件字节不变 |
| P1 Ubuntu 必跑测试失败 | `resolveExecutable` 用例改为 `describe.runIf(win32)` | `win32-units.test.ts` |
| 建议：policyVersion 绑定配置 | 默认由实际审批规则/敏感路径派生 | `policy.test.ts` / `policy-version.test.ts`：规则变化后旧 Proposal 被拒 |

## 第三轮复审阻断项复验

| 项 | 修复 | 证据 |
|---|---|---|
| P1 非 Windows `exec_command` 失效 | 新增跨平台 `src/executable.ts`（Windows 补 `.exe`、POSIX 校验 `X_OK`、相对路径拒绝）；Win32 后端委托同一实现 | `win32-units.test.ts`：POSIX 规则解析、空命令/NUL/目录拒绝、当前平台解析 `node` |
| P1 审批展示路径未绑定执行 | 批准时把绝对路径写入 `ApprovalTicket`；执行端消费票据，缺票据/路径为空/输入哈希不符均拒绝，不再重新解析 | `host-adapter.test.ts`：票据冻结、空票据拒绝、复用 `toolCallId` 换 payload 重新审批；`win32-units.test.ts`：冻结路径不再走 PATH |
| P1 `exec_command` 输出未过注入防线 | `tool_result` 钩子按字段包裹 `stdout`/`stderr`，`exitCode`/`enforcement` 保持可信 | `pi-host-e2e.test.ts`：真实 `exec_command` 的 toolResult 字段级包裹、伪造状态标记被消毒 |
| P1 同一 prompt 内状态不刷新 | 提示词刷新从 `before_agent_start` 改为每次模型请求前的 `context_with_system`；`spec.dynamicSuffix` 作为 `extraSuffix` 合并 | `pi-host-e2e.test.ts`：一次 `prompt()` 两次请求 running→done、静态前缀只出现一次、`context` + `dynamicSuffix` 不丢段 |
| P1 Skill 正文与 Revision 不一致 | `SkillCatalog.open()` 一次性读取正文并绑定哈希；披露只返回快照内容 | `skills.test.ts`：构建后改盘，披露仍是旧正文、哈希不变 |
| P1 ProposalStore 缓存绕过版本守卫 | `create()` 每次先丢弃缓存并重新读盘校验，再追加 | `proposal-store/tests/schema.test.ts`：缓存命中后外部写入未来版本记录仍拒绝追加且字节不变 |

## 第四轮审核 8 项复验

| 项 | 修复 | 证据 |
|---|---|---|
| P1 `partial` 提前终止 | 契约新增 `gate/goal/optional` 分层；gate 未达 → failed、goal 未达 → partial，均在预算内回 `running` 继续修复；`partial` 仅在显式不可重试时才落终态 | `verify.test.ts`（gate/goal/optional、全未达 failed）、`state-machine.test.ts`（partial+retryable→running）、`host.test.ts` |
| P1 取消后仍写盘 | 原子写 `rename` 前复查 Run 状态与 `AbortSignal`；取消时删除临时文件、原文件不变；`ApprovalService` 在副作用前与提交点各查一次 | `executor.test.ts`、`host-adapter.test.ts`（cancel / aborted signal 均不写盘） |
| P1 exec 幂等/崩溃恢复 | 策略预检 → 持久化 `tool.dispatched` → spawn → `tool.completed`；同 `toolCallId` 只执行一次，换 payload 拒绝；已派发未终态由 `recover().unknownExecutions` 上报，禁止自动重跑 | `host-adapter.test.ts`（重复调用、运行中重复、崩溃残留、intent 时序） |
| P1 token/cost 预算未贯通 | assistant `message_end` 累计真实 usage；`budgetUsage` 返回 tokens/cost；预算耗尽在运行中触发 `awaiting_user` 安全暂停并 abort 当前流 | `audit-regression.test.ts`（100 tokens / 0.5 cost 触发暂停与 error 事件） |
| P1 MVP 交付映射缺失 | 新增 [MVP 交付映射](../../../docs/plans/MVP-delivery-matrix.md)：逐项绑定批次/证据；MCP、审批台、验证结果、隔离状态、Session 恢复列为必须项而非增强 | `docs/plans/MVP-delivery-matrix.md`、`docs/testing.md` |
| P2 拒绝审批无审计 | `approval.requested/decided` 移到真实审批入口 `ApprovalBroker.gate`；`ApprovalService` 检测外部审批后去重 | `host-adapter.test.ts`（拒绝仍有两事件）；`audit-regression.test.ts` 生命周期仍各一组 |
| P2 压缩引用错位 | 从 `entry_appended` 捕获压缩条目 id；`summaryRef` 指向该条目，缺失时为 null，不再用 `firstKeptEntryId` 冒充 | `runtime-pi.test.ts`（entry_appended → compaction_end、无条目为 null） |
| P2 RegressionSet 缺统计 | 新增 p50/p95/mean/max 聚合、单用例指标边界与基线阈值（p95 主口径） | `regression-set.test.ts`（5 样本统计、基线超标、缺指标） |

### 架构边界

- 新增 `packages/runtime-contracts`：审批/工具/上下文/状态钩子契约唯一真源；`runtime-pi` 兼容 re-export，`agent-host` / `context-engine` 直接依赖契约包。
- [architecture.md](../../../docs/architecture.md) 增加「提交顺序与失败恢复」：apply / exec / 审批 / Pi 会话映射 / SQLite 投影的提交顺序与未知结果处理。

## D2：Session 恢复与 apply 并发（本轮增量）

| 项 | 实现 | 证据 |
|---|---|---|
| Session / 模型上下文恢复 | `resumeHostSession()` / `openHostSession({ resume: true })`：文件存在则恢复消息，缺失/为空直接报错；句柄返回 `resumed` / `restoredMessages` | `pi-host-e2e.test.ts`：prompt → dispose → resume 消息一致；缺失文件负向 |
| apply 并发串行化 | `ApprovalService` 用 `wx` 锁文件（`apply-<proposalId>.lock`）串行化同一 Proposal；并发调用返回 `apply-in-progress`；崩溃残留由 journal pending 上报 | `approval-service/tests/service.test.ts`：并发两次仅一次副作用 |
| 记账失败回滚 | 副作用落地后注册 `setRollback`；`ProposalStore.apply` 失败时恢复原文件并返回 `apply-rolled-back`，回滚失败记 `rollback-failed` | `approval-service/tests/service.test.ts`（模拟记账失败）、`sandbox/tests/executor.test.ts`（回滚恢复原文件） |

## D1：桌面审批台（本轮增量）

| 项 | 实现 | 证据 |
|---|---|---|
| 审批队列与快照 | `ApprovalConsole` + `createDesktopController`：pending / runState / enforcement / verification / changedFiles；批准/拒绝/超时/取消 | `agent-host/tests/approval-console.test.ts`（5 用例） |
| Electron 壳 | `apps/desktop`：单实例锁、`contextIsolation`/`sandbox`、最小 preload、IPC 参数校验 | `apps/desktop/tests/bridge.test.ts` |
| 端到端冒烟 | Electron 加载 renderer → preload 注入 → `desktop:decide` IPC → 队列清空 | `SMOKE_READY` / `SMOKE_PRELOAD object` / `SMOKE_DECIDE true 0`；截图 `poc/m0/B/D1-desktop-smoke.png` |

## 环境与边界实测

- 本机令牌为 Medium、无 `SeRelabelPrivilege`；`%TEMP%` 下用户自有目录可设置 Low 标签，`D:\WorkSpace`（Administrators 所有）不可，故仓库工作区最终走 `degraded`（DACL 也无法改写）。
- 子进程环境为显式 UTF-16 环境块 + `CREATE_UNICODE_ENVIRONMENT`，不泄漏宿主密钥。
- 硬链接：授权后创建的别名被拒；授权前已存在的外部硬链接会随 DACL 传播获得 ACE 与 Low 标签，已在 `docs/security.md` 登记为 `partial`。
- 未在 Electron `utilityProcess` 下复测；`koffi` 为可选后端，缺失即 `degraded`。

## 复现

```text
pnpm test -- packages/sandbox packages/context-engine
pnpm test:coverage
```
