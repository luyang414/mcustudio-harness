# Agent 生命周期差距：落地路线图（v2 · 按评审收缩）

> 状态：历史快照，仅作历史参考，不构成当前需求或工程依据。


**日期**：2026-11-14　**依据**：[2026-11-15-agent-lifecycle-detailed-report.md](2026-11-15-agent-lifecycle-detailed-report.md) 第 7 章；用户对本计划 v1 的逐条评审（2026-11-14）。

**性质**：**路线图，不是 11 个补丁的原样执行清单**。非规范历史快照，归档于 `docs/research/`，不作为需求或实现依据，不形成修订链。产品与验收以 [docs/product.md](../product.md) 为准，工程事实入口见 [docs/engineering.md](../engineering.md)，文档归属见 [docs/AGENTS.md](../AGENTS.md)；历史查 Git。本文所有内容均为历史记录，不构成当前依据；需要继续遵守的约束已迁入正式文档（迁移时逐条核对）。

**适用基线**：实施 A 阶段时工作树为 `HEAD = 2ce86ca`（`fix: harden agent lifecycle and DSH integration`，已把此前的 92 项改动提交），**工作树干净**；本轮 A 阶段改动为未提交状态，未提交、未切分支。所有行号均指这个工作树，不代表已发布构建。

---

## 0. 定位与执行顺序 v2

**方向确认**（沿用 v1）：保留 Pi 的会话、循环和压缩，借鉴 DSH 已验证的行为；不移植 DSH 服务端引擎、不引入第二套 Agent Loop、不把范围扩到多 Agent / 插件平台。

**v1 的问题**：把 21 条不足铺成 11 个并列补丁，容易让人以为要按顺序全做。评审意见是「适合当路线图，不能按 11 个补丁原样执行」——v2 据此把工作收敛成**一条有门槛的链**：先把可观测性和文档对齐，尽早拿到基线，再按已复现的问题逐项推进。

| 阶段 | 内容 | 进入下一阶段的门槛 | 目的 |
|---|---|---|---|
| **A** | **03 文档对齐 + 01′ 请求证据（最小版）** | 同会话跨重启版本可比；`coding-wire.test.ts` 核对最终请求通过 | 让「一次请求」可解释 |
| **B** | **02′ 失败尝试（小补丁）+ 08′ 已有能力回归** | 失败 / 取消 / 缺结束记录分类正确、不重复计数；已有能力回归全绿 | 固定可观测口径 |
| **C** | **09′ 基线评估（提前，不等 04–07）** | 固定本轮 DSH 对齐后的版本；`deepseek/deepseek-v4.1-flash` 多工程交错对照；**先判答案正确、可核查**，再比耗时与工具调用 | **更早知道差距在提示词、工具行为还是模型本身** |
| **D** | **04′–07′ 按已复现的问题逐项推进** | 每项先有可复现问题与失败测试，才启动 | 避免为「可能有差距」提前施工 |
| **E** | **10 保留量化门槛；11 单独验收** | 10 需 09 的样本证明有成本；11 需用户明确授权 | 有数据再优化 |

**关键变化**：09 从 v1 的「P1 末位」提前到 **C 阶段**；04–07 从「并行铺开」改为「按复现逐项」；01 从「请求证据 v2（跨会话摘要 + 重写版本）」收缩为「同一会话跨重启可比」。

---

## 1. 评审采纳的调整（逐条 + 源码依据）

| # | 条目 | v1 的问题 | v2 调整 | 证据 |
|---|---|---|---|---|
| 1 | **01 目标** | 要求「跨会话摘要相同」，却按 `sessionId` 派生密钥，自相矛盾；公开会话 ID 不能防离线枚举 | 目标改为**同一会话跨重启可比**；用**本地持久的随机密钥**（非 ID 派生、非公开值） | `request-evidence.ts:27` 现为 `randomBytes(32)`，每次 `createHostExtension` 重生 |
| 2 | **01 范围** | 泛泛说「对 payload 做摘要」 | **先覆盖当前 Chat Completions 路由**，用本地 HTTP 回归核对最终请求；其他路由标 `unknown` | `apps/agent-host/tests/coding-wire.test.ts:15-60` 是 `openai-completions` / `command-go` / `deepseek/deepseek-v4.1-flash` 的 loopback 真实 wire 断言 |
| 3 | **01 双摘要** | 计划写「二者不一致时显式标注」，隐含「摘要不等 ⇒ 发生重写」 | 投影视角与发射视角**分别记录**；格式本身不同，**不能凭两个摘要不相等判定重写**；重写只依据显式登记的原因 | Pi `docs/extensions.md:868, 1308, 1333`（payload 改写不反映于 `ctx.getSystemPrompt()`） |
| 4 | **02 计数** | 计划让「无助手消息的结束事件」也计入 `modelAttempts`，会重复计数 | **只补结果分类，不再加一次尝试**；按 `attemptId` 与开始事件合并，区分失败 / 取消 / 缺结束记录 | `scripts/analyze-coding-trajectory.ts:277` `modelAttempts: modelStarts.length \|\| ...` 已按开始事件计数；`:283` 已有 `failedAttempts` |
| 5 | **04 范围** | 一次泛化到 `read_file` / `find_files` / `search_files` / MCP，并改 `CommandOutputEntry` | **先限于 Coding 的 MCP 文本结果**；保留旧命令输出格式与读取行为；保存失败、跨会话拒绝、包装层不二次截断验证后再决定推广 | `read_file` 有原生续读（`coding-tools.ts:257-266`）、`find_files`/`search_files` 已有上限（`:309, 372`）；`coding-service.ts:1125-1129` MCP 全量内联；`untrusted.ts:32-43` 64 KiB 包裹 |
| 6 | **05 范围** | 同时改预算、BM25、续接双层预算 | **先补预算不足提示与续接回归**；BM25 等有召回数据再做 | `skill-catalog.ts:23` 静默 `continue`；`skill-carryover.ts:38, 47` 固定 8 KiB 静默跳过 |
| 7 | **06 方向** | 计划「把 observe 从 `turn_end` 迁到 `tool_result`」 | **不迁钩子**；真缺口是**可信路径来源**——从工具 `details` 取有界结构化路径，不从显示正文解析，不让全仓搜索加载大量目录规则 | `apps/agent-host/tests/coding-context.test.ts:10-39` 已证明 `turn_end` 让规则在同轮下一次请求生效；`coding-tools.ts:326` `find_files` 的 `details.paths` 是数组、`:370` `search_files` 的 `details.matches` 只是**数量** |
| 8 | **07 拆分** | 一个补丁混了 ID 贯通与附件插话 | 拆两项：**ID 由首次提交的一侧生成并在重试时复用**；附件插话明确「已插话 / 已排到下一轮 / 未受理、草稿保留」三态，不静默改成交付到下一轮 | `apps/desktop/src/main.ts:889-905` 当前 `desktop:prompt` **根本不生成** `requestId`；`coding-service.ts:1608` 拒绝、`coding-service.ts:1620-1627` steer 分支丢弃已消费附件 |
| 9 | **09 时机** | 依赖 04–07 全部补齐 | **提前到 C 阶段**；固定版本后先判质量再比性能 | 见 §5 |

**两处事实纠正**（评审指出，已回源码确认）：

- **`ignorable` 不是「在 `types.ts` 登记字段名」**。它是 `SemanticEvent` 上「允许旧读者忽略的扩展字段名」（`packages/event-store/src/types.ts:36-37`），由**写入事件时**传入：`store.append(sessionId, type, payload, { ignorable?: readonly string[] })`（`packages/event-store/src/store.ts:209-227`，`:213` 参数、`:220-227` 非空/无重复校验）。所以 01/02 在**既有事件上加可选字段**时，要在 `emit()` / `sink.append` 的调用点把新字段名列入 `options.ignorable`；**不改 `SEMANTIC_EVENT_TYPES`、不引入 v3 升级器**。现成回归：`packages/event-store/tests/schema.test.ts:126-133`。
- **24 KiB 裁剪只针对桌面展示记录**。`boundJournalRecords(records, maxBytes = 24 * 1024)`（`packages/desktop-protocol/src/journal.ts:23`）及其 `identity` 白名单（`:44-46`）服务于显示投影。**新证据不进入该投影就无需改它**；只有当某个新字段确实要显示在桌面轨迹里，才需登记白名单。v1「必须加进 identity 白名单」是过度要求，撤回。

---

## 2. 硬约束（沿用 v1，含上述两处纠正）

1. **保护现有未提交改动**：先 `git status --short` / `git diff --stat` 存基线；按独立补丁评审 diff；未经用户指示**不提交、不 stash、不切分支**。
2. **旧数据可读**：旧事件 / 旧会话 / 旧快照必须能读；新增字段一律可选，缺失用「未知 / 省略」，不补造结果、不重解释旧 `threshold`。
3. **事件契约**：只在既有事件上加可选字段，写入时登记 `ignorable`；**不新增事件类型**（会被 `types.ts:2-24` / `schema.ts:64-66` / `store.ts:216` / `events.ts:231-234` 四处拒绝，`ignorable` 救不了新类型）；不引入 `CURRENT_EVENT_SCHEMA_VERSION` v3。
4. **Pi 边界**：只有 `packages/runtime-pi` 可 import `@earendil-works/pi-*`；不读私有循环、不 fork SDK、不新增 Pi 公开钩子、不引入第二套 Agent Loop。全部只挂公开钩子。
5. **权限不退化**：新工具 / 取回通道绑定「会话 + 工具调用 + 实际参数」，执行前重校验；拒绝 / 超时 / 取消 / 迟到确认不执行。基础 Coding 不装配 ProposalStore / ApprovalService / Verifier；兼容 task 的 `done` 仍只由 Verifier 批准。
6. **隐私不退化**：请求证据不落 HTTP 正文、headers、凭据、原始正文、图片字节、工具参数。每个补丁带**哨兵测试**。范围分清：`docs/engineering.md:336` 说的是「请求证据」，Pi 会话文件本身是消息真源、存有图片 base64 与工具参数。
7. **测试先行**：先用可控 provider / 现有 fixture 写出可复现的失败测试，确认当前实现为红，再做最小修复，最后验证同层回归。
8. **默认受控、可回退**：新行为带环境变量开关（沿用 `MCU_CODING_SKILL_CATALOG_BUDGET` / `MCU_CODING_SKILL_CARRYOVER` / `MCU_CODING_ATTACHMENT_QUEUE` 模板），关闭后保留既有数据、基本提交与权限校验。
9. **检查与门禁**：本地开发必须运行覆盖改动的单元测试，已通过且未受影响的检查不重复。编辑文档用 `mcu-doc`；声明检查通过 / 提交 / PR 前用 `mcu-pre-push-checks`；改兼容完成契约用 `mcu-verifier-change`（本路线图不改）。
10. **需单列审批**：真实模型请求、依赖升级、桌面 E2E / CDP / 安装包 E2E / 真实窗口冒烟，**只在用户明确要求时运行**；本路线图不构成运行授权。

---

## 3. 阶段 A：03 文档对齐 + 01′ 请求证据（最小版）

### 3.1 补丁 03　文档状态对齐（不变，可先做）

使用 `mcu-doc` 修改 `docs/engineering.md`：

- `:244, 269-316` 的 HAR-01–06 任务清单状态与 `:318-320`「当前实现状态」对齐（已落地的勾掉或改写为「已实施，状态见本节末」）。
- `:38` 把「Coding 不覆盖 Pi 自动压缩默认值」补成「不覆盖，实际阈值取决于 `agentDir/settings.json` 现状；源码不传 `spec.compaction`（`coding-service.ts:1020-1171`），写入 `enabled:false` 会关闭自动压缩」。
- `:336` 补范围说明「请求证据不存 HTTP 正文 / 凭据 / 图片 / 工具参数；Pi 会话文件本身是消息真源，存有图片 base64 与工具参数」。
- `:328` 与 `packages/agent-host/src/workspace-read.ts:94, 120` 不符（92 项改动已把 `read_file` header 改为实际 `endLine`）——按**当前工作树源码**订正，不按旧描述反推实现。
- **不改** `docs/requirements/archive/2026-11-14-agent-lifecycle-implementation-plan.md`（历史快照，历史查 Git）。

验收：`pnpm verify:docs`（含负向控制）、`pnpm lint`、`git diff --check`。

### 3.2 补丁 01′　请求证据（收缩版）

**目标（替换 v1 目标）**：**同一会话跨重启可比**。不要求、也不宣称「跨会话摘要相同」；不把公开会话 ID 当密钥材料。

**现状**：`packages/runtime-pi/src/request-evidence.ts:26-67` 用 `randomBytes(32)`（`:27`）+ `createHmac`（`:29`），每次 `createHostExtension` 重生（`events.ts:865-869`，调用点 `session.ts:371`），`agent_settled` 清空（`events.ts:901`）；`describe()` 只有 `roles` / `blocks` / `systemVersion`（`:33-49`），`request()` 有 `configuredRoute` / `historyLeaf` / `compactionEntry` / `toolCount` / `toolSchemaVersion`（`:54-66`）。`context_with_system`（`events.ts:872-885`）是请求时投影、不写回会话文件（`session.ts:266, 406`）。

**密钥设计**（v2 核心）：
- 用**本地持久的随机密钥**：进程首次需要时从 `MCU_PREFERENCE_DIR`（Electron `userData`，工作区外）读取一个 32 字节随机文件；不存在则 `randomBytes(32)` 生成并以 `0600` 写入。它与 `project-resource-grants.json` 同目录，按敏感材料处理：**不进源码、snapshot、日志、导出、模型上下文**。
- 密钥带 `keyEpoch`（如文件内容的短摘要）写进证据；**密钥轮换 / 丢失后旧版本不可比**，此时显式标 `unknown`，不假装连续。
- 摘要仍是「密钥 + 内容」的 HMAC，**不落正文**：相同内容在同一会话跨重启得到相同版本；不同内容得到不同版本。随机密钥（而非 ID 派生）才使离线枚举不可行。

**范围（先窄后宽）**：
- 先覆盖**当前 Chat Completions 路由**：`api: 'openai-completions'`（Command Go / `deepseek/deepseek-v4.1-flash`，见 `coding-wire.test.ts:47-50`）。其他路由的 wire 摘要标 `unknown`，不猜。
- **用 `apps/agent-host/tests/coding-wire.test.ts` 的本地 HTTP loopback 回归核对最终请求**：该测试已用真实 `createServer` 捕获 `WireRequest`（`:10-13, 26-30`），并断言 tool 消息键、`<file ...>` header、`Use offset=N to continue.`、不含 `[truncated]`（`:54-60`）。新增断言：wire 里的 system 字段与 `wireSystemVersion` 对应、两视角分别记录、重启后同内容同版本。

**双视角分别记录（不靠摘要比较判重写）**：
- `contextVersion`：`context_with_system` 投影视角（`describe(messages)` + `systemSections` 名与内容摘要）。
- `wireSystemVersion`：`before_provider_request`（`events.ts:888-900`）拿到的 `event.payload` 中**真正发送的 system 字段**摘要（Pi `docs/extensions.md:868, 1308, 1333` 证明 payload 改写不反映于 `ctx.getSystemPrompt()`）。
- 两者**格式本身不同，是常态**。**不得凭二者不相等判定发生了重写**。重写判定只依据 `noteRewrite(reason, sections)` 在改写点显式登记的原因（枚举 `goal | plan | scoped-instructions | skill-revoked | skill-carryover | compaction | time`），由 `coding-resources.ts:174-187` / `scoped-instructions.ts:72-82` / `skill-carryover.ts:49` 等改写处通过 `BridgeContext` 回调登记（**只登记元数据，不登记正文**）。
- 两个摘要各自的用途是「**同一视角下**跨重启 / 跨请求比较」，不用于跨视角比较。

**先写失败测试**：
1. `packages/runtime-pi/tests/model-attempt-events.test.ts`：两个独立 harness 实例加载**同一持久密钥**、输入相同 system / tools → `contextVersion` / `wireSystemVersion` 各自相同（当前实现会因随机 key 失败）；内容变化 → 版本变化；内容回退 → 回到旧值；密钥轮换后旧值标 `unknown`。
2. 同上：`contextVersion !== wireSystemVersion` 时**不产生** `rewrite`；只有 `noteRewrite` 被调用才产生 `rewrite.reason`。
3. `apps/agent-host/tests/coding-wire.test.ts`：新增 loopback 用例，断言 wire 请求的 system 与 `wireSystemVersion` 一致、投影与 wire 分别记录、哨兵不含 `private` / `apiKey`。
4. 旧事件缺新字段 → 读取为未知，不抛错。

**改动清单**：
- `packages/runtime-pi/src/request-evidence.ts`：持久密钥加载与 `keyEpoch`；`versionOf` 改用持久密钥；`describe` 增 `systemSections`；新增 `wireVersionOf(payload)`；新增 `noteRewrite()` 与 `rewrite` 字段；`request()` 输出 `contextVersion` / `wireSystemVersion` / `rewrite` / `keyEpoch`，`version` 升 `2` 但保留 `version:1` 读取兼容（新字段一律可选）；`clear()` 只清 `shape`，不清持久密钥。
- `packages/runtime-pi/src/events.ts`：`BridgeContext` 增 `noteContextRewrite?`；`context_with_system` 改写时登记；`before_provider_request` 计算 `wireSystemVersion` 并把 `attemptId` / `cycleId` / `logicalStepId` 一并交给 `ctx.timing.providerRequest(...)`。
- `packages/runtime-pi/src/coding-resources.ts` / `scoped-instructions.ts` / `skill-carryover.ts`：在改写点登记 `reason`（只元数据）。
- **写入事件时**把新字段名列入 `sink.append` 的 `options.ignorable`（`store.ts:213`）；不改 `types.ts` 白名单、不加 v3、不改 `journal.ts`（新证据不进桌面展示投影）。
- 只有界面确实要展示新字段时，才同步 `snapshot.ts:611-657` / `coding.ts:209-227` 的接口 + validator（严格校验会拒读整份快照）；**默认不改**。

**验收**：
```
pnpm exec vitest run packages/runtime-pi/tests/model-attempt-events.test.ts apps/agent-host/tests/coding-wire.test.ts apps/agent-host/tests/coding-usage.test.ts packages/event-store/tests/schema.test.ts
pnpm typecheck
```

**回退**：`MCU_CODING_REQUEST_EVIDENCE_V2=0` 回旧随机 HMAC；`version:1` 事件仍可读。

**风险**：持久密钥文件本身要防泄漏（权限、不进导出）；`keyEpoch` 变化会导致历史版本断档，必须显式标未知而不能静默重算；`wireSystemVersion` 只对已验证的 Chat Completions 路由有意义。

---

## 4. 阶段 B：02′ 失败尝试 + 08′ 已有能力回归

### 4.1 补丁 02′　失败尝试（收缩为小补丁）

**目标**：给「没有产生 assistant 消息的尝试」补**结果分类**，**不新增一次尝试计数**。

**现状**：`scripts/analyze-coding-trajectory.ts:277` 的 `modelAttempts` 已按 `modelStarts.length` 计数；`:283` 已有 `failedAttempts`（`modelEnds` 中 `status === 'failed'`）；`:281` `retries` 只数 `auto-retry-start`。`packages/runtime-pi/src/events.ts:364-441` 的 `ModelEventTracker` 生成 `attemptId`；`apps/agent-host/src/coding-messages.ts:14` 明确「never infer retry from stopReason」。Pi 传输层内部重试**无公开钩子**（`docs/extensions.md:862, 897-899`；`types.d.ts:1209-1250`），继续记 `unknown`，**不包装 `streamSimple`**（见 §8）。

**改动**：
- `events.ts`：`ModelEventTracker.finishAttempt()` / `runEnd()` 在尝试以 `failed` / `cancelled` / `unfinished` 结束且无对应 `message_end` 时，给**既有** `model.attempt.ended` 的 payload 加 `outcome: 'no-assistant-message'` 与 `attemptId`。不新增事件类型。
- `scripts/analyze-coding-trajectory.ts`：**不动 `modelAttempts`**；把 `model.attempt.ended` 按 `attemptId` 与 `model.attempt.started` 合并，输出 `attemptOutcomes: { failed, cancelled, missingEnd, noAssistantMessage }` 的**结果分类**，并给每条标 `attemptEvidence: 'event' | 'inferred' | 'unknown'`。DSH 侧 `assistant/attempt` 解析（`:307-339`）保持不变，两边口径分别标注、不混算。
- 写入时把新字段名列入 `options.ignorable`。

**失败测试**：`packages/runtime-pi/tests/model-attempt-events.test.ts`（`before_provider_request` 后无 `message_end` 即 `agent_settled`）、`tests/coding-trajectory-analysis.test.ts`（两次提交 / 一次失败无助手消息 / 一次显式重试 / 一次压缩 / 失败后继续成功；断言 `modelAttempts` **不因新增结束事件而增加**）。

**验收**：
```
pnpm exec vitest run packages/runtime-pi/tests/model-attempt-events.test.ts apps/agent-host/tests/coding-retry.test.ts tests/coding-trajectory-analysis.test.ts
pnpm typecheck:scripts
```
**回退**：新字段缺失即旧口径；输出注明历史记录精度。

### 4.2 补丁 08′　已有能力回归（收缩为「只固定已有行为」）

不新增产品能力，只把**当前已实现**的行为用可控 provider 固定成回归，断言落在**模型实际入参**（`fake-provider.ts:142-160` 的 `captureStream` 捕获 `requests`；`coding-resources.test.ts:52` 的 `request(model)` 模式）：

- `apps/agent-host/tests/coding-compaction.test.ts`：真实 Pi 压缩后继续修改、批准原测试、独立读盘与复测；摘要进入模型上下文、目标保留、工具无重放。
- `packages/runtime-pi/tests/coding-resources.test.ts`：撤权后下一请求不返回正文；压缩续接六类（只见目录 / 正文仍在保留段 / 正文被压掉 / 撤权或版本变更 / 重复压缩 / 重启）。
- `apps/agent-host/tests/coding-permission-scope.test.ts` / `coding-mcp.test.ts`：只读 / 计划下 MCP 与 `update_goal` 不出现在**发给模型的工具 schema**；能力切换后旧调用迟到抵达被拒绝。
- `apps/agent-host/tests/coding-queue-recovery.test.ts`、`coding-attachments.test.ts`：忙时附件与跨进程恢复。
- `packages/runtime-pi/tests/skill-catalog.test.ts`：大目录 `omittedCount` 与唯一入口不被静默裁掉。

**不运行**桌面 E2E / CDP / 安装包 E2E（除非用户明确要求）。验收：`pnpm exec vitest run <上述测试>` + `pnpm typecheck`。

---

## 5. 阶段 C：09′ 基线评估（提前）

**为什么提前**：目标是判断质量是否接近 DSH，不必等 04–07 全部补齐。前置只有 01′/02′/08′ 提供的可观测口径，不含 04–07。

**已有初步基线（实施 A 阶段时发现）**：`HEAD = 2ce86ca` 的 `docs/engineering.md:320` 已记录一轮固定 GPIO 源码、空会话、Command Go `deepseek/deepseek-v4.1-flash`、Chat Completions 的 **DSH headless 与 McuStudio Host 各 3 次交错只读对照**：六份答案均覆盖主链路但未完整说明型号配置回退与宏表覆盖，完整质量门槛两组均 **0/3**；轮次耗时中位数 261.09 / 336.19 秒、工具调用中位数 72 / 110，且明确「样本少、缓存不受控、schema 与结果格式不同，数字只用于定位调查开销」。`:336-346` 另有提示词三版交错实验（18 次尝试 / 16 份有效答案）。因此 C 阶段不是从零开始，而是**复用并扩展**这份基线：补多工程、固定更多条件、先做完整质量 rubric，再把差距归因到提示词 / 工具行为 / 模型本身。

**固定版本**：在阶段 B 完成后固定「本轮 DSH 对齐后」的构建与配置（记录 commit / 工作树补丁身份、模型路由、API、effort、权限档、资源目录、初始历史），后续 04–07 的改动作为**独立候选**在此基础上逐项评估，一次只改一项。

**模型与样本**：`deepseek/deepseek-v4.1-flash`（与 `coding-wire.test.ts:48` 的 `openai-completions` 路由一致），**多个工程**（不同目录结构 / 技术栈），每个配置**至少 3 次交错执行**，避免「总是后运行的方案获得缓存优势」。记录预热方式、缓存条件与连接失败；无法控制服务端缓存时明确限制。

**先判质量，再比性能**：
1. 质量 rubric 先行：关键符号、入口到输出的证据链、跨模块闭环、可核查引用、无虚构结论、失败门禁如实报告。
2. 质量不合格的性能数字**不作为收益**。
3. 再报墙钟 min / median / max、首内容时间、逻辑请求数、可观测重试、工具调用数与耗时、压缩触发、provider 用量桶；**估算单列**，不与 provider 用量混算。
4. 落在基线波动内只记趋势；不同 API 的历史样本（Responses vs Chat Completions）只作**外部参照**，不冒充控制组。

**归因输出**（这一阶段的核心交付）：把差距明确归到「**提示词 / 工具行为 / 模型本身**」三类之一或组合，并给出可核查证据。这决定 04–07 里哪些值得做、哪些不必做。

**脚本**：`scripts/analyze-coding-trajectory.ts` 增加 `--config`（固定条件清单）、`--compare`（多轮 min/median/max）、`attemptEvidence` / `stepEvidence` 口径标注；输入上限 64 MiB、缺采样标未知、不复制问题正文 / 工具结果 / 凭据 / 机器绝对路径。新增只读的对照操作口径（写进 `docs/engineering.md` 的 HAR-06 段，用 `mcu-doc`）。

**授权**：离线合成夹具先行（`pnpm exec vitest run tests/coding-trajectory-analysis.test.ts` + `pnpm typecheck:scripts`）；**真实模型请求只在用户明确启用时运行**，普通单测不联网。

---

## 6. 阶段 D：04′–07′ 按已复现问题逐项推进

> 共同规则：每项必须先有**可复现的问题**（09′ 归因或可控 provider 失败测试）才启动；没有复现就记录决定、不施工。

### 6.1 补丁 04′　先限于 Coding 的 MCP 文本结果

**收缩理由**：`read_file` 已有原生续读（`coding-tools.ts:257-266` + `workspace-read.ts` 的 48 KiB 窗口）、`find_files` / `search_files` 已有结果上限（`:309, 372`）；**保存一次有界结果并不能恢复未捕获的部分**。旧命令输出格式与 `read_output` 行为必须原样保留。

**现状**：`apps/agent-host/src/coding-service.ts:1109-1133`（`:1125-1129`）`manager.call(...)` 后仅 `content.map(text)` 全量内联，无 cap / 无 offload / 无 `resultRef`。`packages/runtime-pi/src/untrusted.ts:32-43` 的 `wrapUntrusted` 有 `MAX_UNTRUSTED_BYTES = 64*1024`（`:11`）硬截断并追加 `[truncated]`，且 `neutralizeReservedMarkers`（`:19-29`）会转义 `<...>` 标签——**分页正文与续读指引必须能被模型完整看到，不能被包装层二次截断或转义掉**。

**先验证三件事再决定是否推广**：
1. 保存失败（模拟 `ENOSPC`）→ 保留完整内联结果 + 失败提示，不降级。
2. 跨会话按 `toolCallId` 读取被拒绝；同一会话可恢复。
3. `bounded preview + resultRef + 续读指引` 经 `wrapUntrusted` 后**指引文本与分隔符完整保留**（必要时把指引放在截断预算之外、避免使用会被转义的尖括号标签）。

**改动**：新增一个只服务 MCP 文本结果的 helper（先不动 `CommandOutputEntry`，从而**不触碰 `output-store.ts:84` 的旧记录严格校验**），保存完整文本后返回有界预览 + `resultRef` + 分页读取；开关 `MCU_CODING_MCP_BOUNDED=0`。若后续要推广到 `read_file` / `find_files` / `search_files`，再单独评估 `CommandOutputEntry` 的双读兼容（v1 已记录 `:6-13, 23-25, 29, 73-86` 的风险）。

**失败测试**：`apps/agent-host/tests/coding-mcp.test.ts`（大文本、保存失败、跨会话拒绝、包装层不二次截断）、`packages/runtime-pi/tests/external-tools.test.ts`。

**验收**：`pnpm exec vitest run apps/agent-host/tests/coding-mcp.test.ts packages/runtime-pi/tests/external-tools.test.ts apps/agent-host/tests/coding-execution.test.ts` + `pnpm typecheck`。

### 6.2 补丁 05′　先补预算不足提示与续接回归

**不做 BM25**（等 09′ 的召回数据）：`packages/runtime-pi/src/skill-catalog.ts:23` 目录超预算静默 `continue` → 改为附「还有 N 项可用 `skill_search` 查找」的提示 + `omittedCount` 元数据；`packages/runtime-pi/src/skill-carryover.ts:38, 47` 固定 8 KiB 静默跳过 → 改为「该项已截断，须用 `read_skill` 重读」提示（**先不改双层窗口预算**，避免一次改太多）。

**续接回归**：在 `packages/runtime-pi/tests/coding-resources.test.ts` / `apps/agent-host/tests/coding-compaction.test.ts` 补齐六类场景，断言模型入参含或不含正文、重复投影不增加消息、取消压缩不续接。沿用已有开关 `MCU_CODING_SKILL_CATALOG_BUDGET` / `MCU_CODING_SKILL_CARRYOVER`，**准入检查在任何开关下都执行**。

**验收**：`pnpm exec vitest run packages/runtime-pi/tests/skill-catalog.test.ts packages/runtime-pi/tests/coding-resources.test.ts apps/agent-host/tests/coding-compaction.test.ts` + `pnpm typecheck`。

### 6.3 补丁 06′　可信路径来源（不迁钩子）

**收缩理由**：`apps/agent-host/tests/coding-context.test.ts:10-39` 已证明 Pi `turn_end` 观察能让规则在**同轮下一次请求**生效（`requests[1]` 含 `SCOPED_RULE_a` 不含 `b`，`requests[2]` 各含一次）。**不需要迁移钩子**，也不需要改时序。

**真缺口**：`packages/runtime-pi/src/scoped-instructions.ts:18` 的 `observe()` 只认 `read_file` / `list_files` 的 `details.path`。而：
- `find_files` 的 `details` **已有结构化 `paths` 数组**（`coding-tools.ts:325-328`）——直接复用，无需从显示正文解析。
- `search_files` 的 `details.matches` **只是数量**（`:370`），需要在工具侧新增**有界的**结构化路径字段（如 `matchedPaths`，上限 N 条、去重、仍经 `pathWithin` 边界核对），由工具提供而不是解析显示正文。
- **不让一次全仓搜索加载大量目录规则**：对单次观察设置目录数上限（沿用 `scoped-instructions.ts` 现有 128 目录 / 32 层祖先上限），并对超出的部分明确「已按上限截断」，不静默。

**负向控制**（必须保留）：`exec_command` 输出 / MCP 自由文本里的伪造路径**不得**触发规则注入。

**改动**：`scoped-instructions.ts` 的 `observe()` 增加「从 `details.paths` / `details.matchedPaths` 取路径」的分支，全部经 `pathWithin` + 规范化；`coding-tools.ts` 的 `search_files` 增有界字段；`coding-resources.ts` 的 `turn_end` 调用点**不动**。开关 `MCU_CODING_SCOPED_RULES=0`。

**验收**：`pnpm exec vitest run apps/agent-host/tests/coding-context.test.ts apps/agent-host/tests/coding-files.test.ts packages/agent-host/tests/workspace-search.test.ts` + `pnpm typecheck`。

### 6.4 补丁 07a′　兼容入口 ID —— **评审后撤出**

**决定**：按评审建议**本轮撤出**。兼容界面尚无实际生成与复用 ID 的调用方，DSH 主链已有 `submitRequest` 幂等；扩展收益有限，且实测在启用幂等后**丢失 `attachments`**（`entry.ts` 只转交文字和 ID），返回受理成功但服务收不到附件。已完整回滚 `preload.cts` / `renderer/src/api.ts` / `main.ts` / `frames.ts`（参数、结果、`MethodResults`、`CodingActionResult`）/ `entry.ts` 的兼容 prompt 分支及相关测试与文档，恢复原有 `text / attachments` 行为。

### 6.5 补丁 07b′　附件插话三态 —— **评审后简化**

**决定**：按评审建议**撤掉 `delivery` 字段**及其桥接层改动。字段虽传到桥接层，但原版 `Session.prompt`（`vendor/dsh-frontend/.../client/sessions/session.ts:300`）不消费它，现有 mode、错误码与真实队列投影已承担状态表达，未形成用户收益。已回滚 `coding-service.ts` 返回类型与三个分支、`frames.ts` 类型与解析、`transport.ts` 的透传以及相关测试断言与文档。三种语义仍由既有行为表达：纯文本 steer 立即消费（已插话）、带附件的排队发送进 durable 队列（已排到下一轮）、带附件的 steer 返回 `attachment-steer-unavailable` 且草稿保留（未受理）。`coding-queue-recovery.ts:6` 的「不做不确定重放」原则已迁入正式文档。

### 6.6 评审后的四个实现修复

| 编号 | 问题 | 修复 |
|---|---|---|
| P1 | `bounded-result.ts:69` 指引 `limit:32768` 码点，包装层按 64 KiB 字节截断，实测 40,000 中文字符首页只可见 21,773 字符而 `nextOffset=32768`，续读跳过 10,995 字符 | 新增 `pageByBytes()`（24 KiB 可见字节预算），`read_output` 的 `nextOffset` 跟随本页实际输出；提示改为按 `nextOffset` 续读。回归覆盖 40,000 中文字符逐页不跳字 |
| P2 | 兼容入口启用幂等后丢附件 | 随 07a 撤出一并消除 |
| P2 | `compareSummaries` 在条件不一致时仍汇总所有样本并附第一份配置，不同模型被合成一组中位数 | 固定条件缺失或不一致都**拒绝汇总**并抛错（`conditionsEnforced: true`）；回归覆盖不同工程、不同模型、缺条件三种混算 |
| P2 | MCP 保存失败原因只放 `details`，模型正文看不到，且无回读记录 | `boundMcpResult` 把失败原因与「无回读记录、内联正文可能被截断」放在**正文开头**，包装层截断前可见；`details` 仍保留供 UI |

### 6.7 06 真实链路验证

新增 `apps/agent-host/tests/coding-context.test.ts` 的回归：不再只手工构造 `details`，而是让真实 `find_files` / `search_files` 工具结果经 Pi `turn_end` 观察后，断言下一次**真实模型请求**里只注入已触及子目录的规则、各规则出现一次且有界。

**验收**：`pnpm exec vitest run packages/agent-host/tests/bounded-result.test.ts apps/agent-host/tests/coding-context.test.ts tests/coding-trajectory-analysis.test.ts packages/desktop-protocol/tests/frames.test.ts apps/agent-host/tests/entry.test.ts apps/agent-host/tests/coding-attachments.test.ts apps/agent-host/tests/coding-queue-recovery.test.ts apps/agent-host/tests/coding-mcp.test.ts apps/agent-host/tests/coding-execution.test.ts apps/desktop/renderer/tests/desktop-actions.test.ts` + `pnpm typecheck`。

### 6.8 代码审核后的修复（2026-11-15）

按 `mcu-code-review` 复核本轮变更，确认并修复：

| 级别 | 问题 | 修复 |
|---|---|---|
| 阻断 | `wireSystemOf` 在 Anthropic 形态（`system` 在顶层、`messages` 无 system 角色）永远返回 undefined，`wireSystemVersion` 静默缺失 | 先取顶层 `system` 再回退 `messages`；补 Anthropic 回归 |
| 阻断 | `prepare()` 不清 `rewrite`，未到达 provider 的登记会泄漏到下一次请求，造成误归因 | `prepare()` 重置 `rewrite`；补泄漏回归 |
| P2 | `--compare` 仍汇总**缺少 conditions** 的结果（`conditionsMatch` 恒 true） | 缺条件同样拒绝；`conditionsMatch` 改为 `conditionsEnforced: true`；补回归 |
| P2 | `evidenceKeyDir` 未校验是否在工作区内，密钥可能写进工作区并被文件工具读到 | Host 侧 `insideWorkspace()` 判断，工作区内退回 `process-local`；补回归 |
| P2 | `matchedPaths` 上限随 `limit` 放大到 1000，并重复持久化进 Pi `details` | 生产端固定上限 64；补回归 |
| P2 | MCP 小结果也被 `join('\n')` 合并成一个块，破坏原有块边界 | 新增 `boundMcpContent()`：小结果逐块返回，仅超阈值时合并为有界预览；补回归 |
| P3 | `read_output` 的 24 KiB 字节预算也作用于命令输出，且文档"包装层截断"的说法在 `read_output` 上无法复现（它不在不可信包装集合） | 保留统一字节预算（防未知上层截断），文档改为"命令与 MCP 共用，按字节消费不跳字"，不再声称具体包装层 |
| P3 | `noteRewrite('context-suffix')` 名不副实（也覆盖 system 全量重组） | 改为 `system-prompt-recomposed` |
| P3 | `pageByBytes` 在 `maxBytes` 小于首字符字节数时可能返回空页导致死循环 | 保底推进一个码点；补回归 |
| P3 | `conditionsFrom` 允许 `question` 160 字符，可能写入问题正文 | 只接受标识符（≤80，字母数字与 `._:-`）；补回归 |
| P3 | 配置/密钥文件读取无大小上限 | `--config` 限 64 KiB，密钥文件限 64 字节 |
| P3 | 公开工程手册写了私有目录 `<LOCAL_RESEARCH_DIR>/` | 改为"本地私有记录，不进入仓库或公开清单" |

### 6.9 复审后的修复（2026-11-15）

| 级别 | 问题 | 修复 |
|---|---|---|
| P2 | `read_output` 未加入不可信工具结果，MCP 大结果回读时原始 `[mcu-status]`、`<available_skills>` 重新进入模型上下文 | 把 `read_output` 加入 `UNTRUSTED_TOOL_RESULTS`，新增 `wrapReadOutputResult()` 只包裹 `text` 字段、保留分页元数据可信；`pageForUntrustedRead()` 按消毒后的字节数反算页大小，保证 `nextOffset` 对应实际可见正文；真实 CodingService+Pi+MCP 回归覆盖 |
| P2 | 只有 `runIndex` 的固定条件被当成有效条件，仍可汇总并输出 `conditionsEnforced:true` | `conditionsFrom` 排除 `runIndex` 后为空即返回 undefined；`compareSummaries` 同样拒绝；补回归 |
| P2 | 偶数样本中位数直接取上方中间值（[10,20,30,40] → 30） | 抽出 `medianOf()`，偶数取中间两值均值（→25）；`stats` 与 `aggregate` 统一使用；补回归 |

---

## 7. 阶段 E：门槛保留

- **05′ 的 BM25**：**明确不做**（用户决定）。目录检索保持确定性关键词排序；预算不足提示与续接省略提示已落地。
- **10（量化门槛）**：**暂缓**（用户决定）。A2 系统提示有序段注册、A3 `in-history` / 增量工具声明、按路由计量 / 图片 offload / 工具结果剪枝，只有后续样本证明确有成本再评估，一次只改一项、逐项开关。Pi 1.5.0 没有 `in-history` 等价物，当前版本明确不做；升级时按 `docs/engineering.md:40` 核对事件类型与时序。
- **11（单独验收）**：**用户已授权**用 Command Go `deepseek/deepseek-v4.1-flash` 验证并完成：CDP 冒烟 10/10、CDP 进阶真实命令审批 10/10、`dsh-coding-live.spec.ts` 双技术栈 COD-18 **2 通过 / 1 跳过 / 0 失败**（真实失败 exit 1 → 模型只改指定文件 → 独立复测 exit 0、4/4 通过，全程无代码干预）。凭据只从 `~/.pi/agent/auth.json` 运行时读取。Windows 安装包打包与 `test:e2e:packaged` 按用户叫停未继续。以上**不证明通用 Coding 质量持平**。
- **最大方案缺口：实验归因**。09′ 的未见工程实验同时更换了工程、预先提供固定证据并禁用了工具，只能说明模型在给定材料上的**单步回答表现**；它不能证明原先差距主要来自工具循环，也不能证明生产提示词已有泛化收益。工程手册 HAR-06 任务 5/6 的勾选状态已改为**未勾选**，明确区分「分析工具已实现」与「质量评估已完成」；09′ 归因段落已改为保守措辞。下一步应先在未见工程上做完整的调查、修改与验证任务，每次只改变一项提示词或工具行为，只有能改善成功率、减少漏证据或无效操作的改动才继续保留和推广。

---

## 8. 明确不做与边界记录

1. **A1 的「逐字节可重建」**：与「Pi 会话文件是真源 + 请求证据不落正文」的隐私取舍冲突。用 01′ 的「同会话跨重启可对齐、可解释」替代；在 `docs/engineering.md` 写明重建边界。
2. **A4 完整 `assistant/attempt` 与 B1b provider 内部重试**：Pi 全量钩子表（`types.d.ts:1209-1250`）无传输层重试钩子，`before_provider_headers` 重试不复触发（`docs/extensions.md:862`），`provider_stream_event` 不持久化（`:897-899`）。唯一替代是包 `streamSimple`（`fake-provider.ts:161-177` 是形状参照），但流语义 / `onPayload` / `onResponse` / AbortSignal 等价性风险最高，**本轮不做**；用 02′ 的结果分类替代，明确标注 `unknown`。
3. **C1 策略化项目资源准入**：当前 `project-resource-grants.json` 的 SHA-256 文件级授权虽然运维成本高，但安全上更保守（内容变更即失效、权限档位不授予资源信任）。改成策略引擎需独立安全评审与迁移设计，本轮不做。
4. **7.5 全部范围差异**：多 Agent / 插件平台 / worktree / spec graph / 后台任务 / 远程 Tailscale / 浏览器端冷会话 Skill 目录。`docs/product.md:11` 明确只交付单 Agent Coding 桌面。
5. **移植 DSH 服务端会话引擎 / 重写 Pi Loop / 第二套 Agent Loop**：`docs/engineering.md:36, 48` 明确禁止。

---

## 9. 检查矩阵与测试基建

| 改动面 | 必需检查 |
|---|---|
| 每个补丁 | `pnpm exec vitest run <覆盖改动的测试>`；`pnpm typecheck` |
| 事件 / 请求证据 / 分析器 | 加 `packages/event-store/tests/schema.test.ts`、`store.test.ts`、`tests/dsh-stats.test.ts`、`pnpm typecheck:scripts` |
| 协议 / DTO / 包边界 | `pnpm verify:boundaries`、`pnpm verify:workspace-deps`、`pnpm build` |
| 工具 / 输出 | `pnpm build`（改动进入打包产物时） |
| 文档 | `pnpm verify:docs` + 门禁负向控制 |
| 提交 / PR 前 | `mcu-pre-push-checks`、`pnpm verify:secrets`、`git diff --check`、`pnpm lint` |
| 桌面 / 安装包 / 真实模型 | **仅用户明确要求**：`pnpm test:e2e`、`pnpm test:e2e:packaged`、`pnpm test:cdp`、`pnpm desktop:pack:win` |

**测试基建**（写失败测试时复用，不另造夹具）：

| 夹具 | 位置 | 用途 |
|---|---|---|
| 本地 HTTP loopback 真实 wire | `apps/agent-host/tests/coding-wire.test.ts:15-60` | **01′ 的首选核对点**：`openai-completions` / `deepseek-v4.1-flash`，断言最终请求形状与续读指引 |
| `createFakeModel` / `FakeTurn` / `requests` | `packages/runtime-pi/tests/fake-provider.ts:12-28, 125-193`（`captureStream` 在 `:142-160`） | 可控 provider，断言模型实际入参 |
| `codingFixture().open(...)` | `apps/agent-host/tests/coding-fixture.ts:10-49` | 真实 CodingService + 真实 Pi 会话文件 |
| `harness()` / `h.call(...)` | `packages/runtime-pi/tests/model-attempt-events.test.ts:6-43` | 直接驱动 Pi 钩子、捕获语义事件 |
| `descriptor` / `fakeEvent` / `gate` | `packages/runtime-pi/tests/helpers.ts` | 审批与事件合成 |
| 提示词 / 上下文断言 | `apps/agent-host/tests/coding-system-prompt.test.ts:10-23, 39`、`coding-context.test.ts:10-39` | 断言 system 与工具确实到达真实请求 |

---

## 10. 风险登记

| 风险 | 缓解 |
|---|---|
| 覆盖 92 项未提交改动 | 基线快照 + 独立 diff 评审；不 stash / commit / 切分支 |
| 持久密钥泄漏或轮换 | `0600`、不进快照 / 日志 / 导出 / 模型上下文；`keyEpoch` 变化时旧版本显式标 `unknown` |
| 旧事件 / 旧会话不可读 | 只加可选字段、写入时登记 `ignorable`、缺失即未知；不重解释旧 `threshold` |
| 新增事件类型被四处白名单拒绝 | 本路线图不新增类型 |
| 24 KiB 裁剪误伤新证据 | 新证据**不进入**桌面展示投影；若将来要展示才登记 `journal.ts:44-46` |
| `wrapUntrusted` 二次截断续读指引 | 04′ 把指引放在截断预算外、避免会被转义的尖括号；作为验收断言 |
| 权限被新通道扩大 | 绑定会话 + toolCallId + 实际参数；命令 / MCP 自由文本不作规则来源 |
| Pi SDK 边界被破坏 | 只用公开钩子；`packages/runtime-pi` 是唯一 import 边界 |
| 把单测当验收 | 文档与报告措辞分离；真实模型 / 桌面 / 安装包单列授权 |
| 性能结论被过度解读 | 先判质量再报性能；不同 API 样本只作外部参照；样本不足只记趋势 |

---

## 11. 证据索引

| 主题 | 位置 |
|---|---|
| 差距条目原文 | `agent-lifecycle-detailed-report.md` 第 7 章（`:414-469`）、第 8 章（`:473-482`） |
| 四份源码调研笔记 | `<RESEARCH_NOTES>\{dsh-core,dsh-session,thinkrail,mcu-impl}.md` |
| 落地改动点核实 | 同目录 `landing-arch.md`（384 行）、`landing-context.md`（416 行） |
| 本轮评审引用的源码 | `apps/agent-host/tests/coding-wire.test.ts`、`scripts/analyze-coding-trajectory.ts:277`、`apps/agent-host/tests/coding-context.test.ts:10`、`packages/runtime-pi/src/untrusted.ts:32`、`apps/desktop/src/main.ts:889`、`packages/event-store/src/store.ts:209-227`、`packages/desktop-protocol/src/journal.ts:23` |
| 工程事实 / 检查矩阵 | `docs/engineering.md:5-48, 166-236, 242-326, 328-379` |
| 产品与验收 | `docs/product.md:29-83, 85-94` |
| 仓库规则 | `AGENTS.md`、`CONTRIBUTING.md`、`CLAUDE.md` |
| DSH / ThinkRail 参照源码 | `<DSH_UPSTREAM>`（`39163dd`）、`<THINKRAIL_UPSTREAM>`（`883affb`） |
