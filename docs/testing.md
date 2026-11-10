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

### 执行补偿日志

`ApplyJournal`：`intent → committed / aborted` 落盘；`pending()` 上报崩溃残留（禁止自动重试）。`pnpm test` 覆盖成功、执行失败、手工 intent 残留、幂等收尾与 `.` / `..` sessionId 拒绝。

## S1 已知缺口

- 审批 UI 通道、并发审批排队与取消；归属 [并行工程轨道](requirements/public/current-baseline.md#L695)。
- 真实 CLI / MCP 工具接入、并发 apply、执行失败补偿/回滚；归属后续增强。
- S2a ACL 联动；归属 [批 1 S2a](plans/S1-closure-and-S2a-plan.md)。
- 跨机共享盘锁、事件保密性、Proposal 与真实 diff 生成联动；`wx` 锁 / `fsync` / HMAC 在 S2 验收时重测并补跨进程 / junction 负向用例。
- 按 [基线 §4.8](requirements/public/current-baseline.md#L388) 从 Pi 会话文件恢复 Session / 模型上下文；当前只写会话文件，不提供恢复入口。
- Electron 最小 preload / 单实例锁 / 退出前任务查询；归属 `apps/desktop`（C6）。

批 0 的任务拆分与批次门禁见 [S1-closure-and-S2a-plan](plans/S1-closure-and-S2a-plan.md)；签收结论见 [s1-review-verdict](../.agents/notes/implemented/process/2026-11-10-s1-review-verdict.md)。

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
