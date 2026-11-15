# 从用户会话到 Agent 结束：DSH / ThinkRail / McuStudio 全链路对比与差距报告

> 状态：历史快照，仅作历史参考，不构成当前需求或工程依据。


**调研日期**：2026-11-14　**性质**：非规范研究快照（归档于 `docs/research/`），不构成产品需求或工程基线，不作为实现依据。产品与验收以 [docs/product.md](../product.md) 为准，工程事实入口见 [docs/engineering.md](../engineering.md)，文档归属见 [docs/AGENTS.md](../AGENTS.md)；历史查 Git。

---

## 0. 结论先行

1. **三者的根本分野是「谁拥有模型上下文的真源」**：DSH 自建事件溯源会话（`SessionEvent` 仅追加日志 → `surface` → `deriveMessages()`），请求是日志的纯函数；ThinkRail 与 McuStudio 都把 Agent Loop / 会话 / Compaction 交给 Pi SDK，差别在「在 Pi 的扩展点上注入多少上下文策略」；McuStudio 另把 DSH 前端整体移植到 Electron + 独立 Host 的架构里。

2. **功能覆盖上，当前工作树已经补齐了旧调研快照判为「缺失」的大部分 P0/P1**。仓库私有归档中的 `2026-11-14-agent-lifecycle-comparison.md` 与随附实施计划是**同一天早些时候的快照**；当前 `HEAD = 8c738c0` 之上有 **92 项未提交改动**，已实现：终态 `settlement`（含 `stopReason`）、`cycleId`/`logicalStepId`/`attemptId`、项目资源准入、Skill 目录预算 / `skill_search` / 压缩续接、按触及目录的工程指令、提交持久受理与对账、忙时附件排队、版本化请求证据、压缩原因细分。若照抄旧报告的「差距清单」会得出错误结论，第 5.7 节给出逐条复核。

3. **因此「我们少了什么」不再是少几个功能，而是四层不足**：
   - **架构性**：没有 DSH 那种「请求可由日志重建」的一等契约；我们靠「Pi 会话文件（真源）+ 语义事件（审计）+ 脱敏请求形状摘要（观测）」三套记录互相对账。
   - **能力性**：系统提示是每轮重算的字符串，不是有序注册段；缺少 `in-history` 系统提示更新、增量工具声明（`developer/message`）、按路由的 token 预算/图片定价、通用 spill 与图片 offload。
   - **策略与信任**：项目资源准入是「工作区外静态 SHA-256 授权」，按目录规则只由两个读工具触发，Skill 目录用字节代理估算、检索为关键词打分。
   - **验证性**：多项能力只有单元测试与文档声明，真实模型双技术栈（COD-18）、桌面交互、Windows 安装包 E2E、HAR-06 同口径交错性能对照均未完成；本次调研也未发真实模型请求、未启动桌面。

4. **范围差异不等于缺陷**：多 Agent / team、Agent preset 与插件平台、git worktree、spec graph、后台任务与子代理、远程 Tailscale、浏览器端冷会话 Skill 目录等，是单 Agent Coding 桌面的明确取舍，不列为不足。

---

## 1. 调研范围、证据与限制

| 对象 | 本地一手来源 | 版本 | 状态 |
|---|---|---|---|
| DSH 上游运行时 | `<DSH_UPSTREAM>` | `39163dd30f703a79079e2d2446545cff3c453738` | 工作树仅 `AGENTS.zh.md` 未跟踪 |
| DSH 中文子系统文档 | 同上 `docs/subsystems/*.zh.md` | 同 commit | 文档与源码逐条对照，冲突时以源码为准 |
| DSH 前端快照（我们移植的来源） | 本仓库 `.dsh-reference/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/source` | `fcc0ad46` | 与运行时 commit 不同，仅用于说明移植的前端 |
| 本机 DSH 安装 | `<DSH_INSTALL_APP_ASAR>` | 本机安装版 | 编译产物，仅作交叉验证 |
| ThinkRail | `<THINKRAIL_UPSTREAM>` | `883affb98416fddd2d8c4f7f18fba92cc435cb4b` | 工作树干净；Pi 1.5.2 |
| McuStudio（本仓库） | `<REPO>` | `8c738c0e0479c18553ade1c4ea08d9d33a4e7f50` + 未提交改动 | Pi 1.5.0 |

**方法**：本地源码 `read` / `grep` / `glob` + 上游子系统文档 + GitHub raw 与官方子系统文档站交叉验证；以旧调研快照为「待验证假设」逐条回源码核对。**未发真实模型请求、未启动桌面、未运行 E2E**。

**限制**：三者运行时版本不同；Pi SDK 版本不同（ThinkRail 1.5.2 / 我们 1.5.0）；DSH 前端快照与运行时 commit 不同；本仓库大量改动未提交，结论对「当前工作树」成立，不代表任何已发布构建。性能数字只作观察，不作因果结论。

---

## 2. 统一分析框架

一次用户提交到 Agent 结束，拆成八个阶段。每一阶段都要能回答「模型到底看到了什么、由谁决定、留下什么证据」。

| # | 阶段 | 要回答的问题 | 该保留的证据 |
|---|---|---|---|
| 1 | 提交 | 是否受理、排队、去重，何时真正进入对话 | 请求标识、回执、提交模式、附件解析、受理/消费位置 |
| 2 | 会话与恢复 | 有效历史分支从哪来，崩溃后如何接续 | 会话真源、分支叶、悬空工具调用处理、压缩条目 |
| 3 | 上下文组装 | 哪些内容对模型可见、谁注入、顺序如何 | 系统分段、项目指令、运行环境、Skill 目录、时间、工具声明 |
| 4 | 请求冻结 | 当步用哪个模型/API/工具 schema | 逻辑请求标识、有效路由、请求头、上下文版本 |
| 5 | 序列化 | 消息数组长什么样 | 角色、内容块、工具调用/结果配对、system 位置、供应商格式 |
| 6 | 执行 | 流、工具、补充消息、重试如何推进 | 首内容时间、停止原因、工具调用与返回、重试观测层级 |
| 7 | 上下文回收 | 何时压缩、丢了什么、补回什么 | 触发原因、被遮蔽范围、保留段、Skill 正文续接 |
| 8 | 结算 | 循环结束后能否继续、业务是否验收 | 最终停止原因、Host 结算、会话可用性、通知；task Verifier 独立 |

**四层记录互不**：① UI 看到的消息记录；② 会话磁盘条目；③ 送进适配器的模型消息；④ 线上 HTTP 请求。隐藏消息可能进入 ③；落盘的 custom 元数据可能完全不进入 ③；工具定义通常独立于自然语言提示，由 provider adapter 决定封装。

更精确地说（`dsh-session` 源码核实）：L2 保存**全部**事件（含边界、失败尝试、重试、请求头、插件记录），L3 只取 5 类 `SurfaceEventType` 且按 `surfaceOp` 折叠后的当前节点——压缩 `replace` 会**遮蔽**旧节点，因此 `packages/core/session/src/surface.ts:78-93` 明确「模型可见 surface 是人类 transcript 的**错误来源**，append-origin 事件才是 transcript 的持久素材，替换副本只属于模型」。L3 也还不是 HTTP：`GenerateOptions` 是提供方中立的请求对象，L4 才由 adapter 序列化并加上认证头、`dsh_session_log` / `dsh_plugin_packages` 扩展字段（`docs/deepseek-llm-api-wire-extensions.zh.md:22-39`）；`docs/subsystems/llm-streaming.zh.md:877` 甚至提醒「loop 观察到一次请求尝试，不能证明惰性终端适配器已开始提供方 I/O」。所以**冻结头 + surface 可重建适配器边界输入，但不是逐字节 HTTP 审计**。

---

## 3. DSH：用事件与 surface 描述每次请求

### 3.1 提交、inbox 与恢复

**从 composer 到 Host 的调用链**（`packages/api/session-controller`，上游 39163dd）：`session.beginSubmission()` 铸造 `requestId` 并生成本地乐观 echo → `POST /api/session/prompt`（Remote 调用，payload 只含具名 `args`）→ Gateway 做资源解析 / 访问控制 / codec / 冷会话自动恢复与并发恢复去重 → `@Remote('prompt')` 把 requestId 落为持久 `MessageSource.rpcId`（`index.ts:469-494`，同时带 `clientTimeZone` / 非 owner 的 `principal`）→ `commands.prompt()` 去重、解析附件 receipt、`fileUploads.bindPrompt(agent, receiptIds, requestId)` 绑定 → `agent.steer()` / `agent.followup()` → `binding.commit()` → `ReactLoopInbox` 持久写 `agent/inbox/spliced` → 返回 `{accepted:true}`（`commands.ts:372-384`；`client/ui-conversation/src/client/service.ts:283-314`）。

去重**以会话日志为唯一依据**：`promptReceipts` 只是 WeakMap 缓存，`hasPromptRequest()` 在 `receipts.offset !== session.seq` 时从 `session.snapshotEvents()` 重放 `agent/inbox/spliced` 与 `user/message`、收集 `message.source.rpcId` 重建集合（`commands.ts:89-94, 389-413`，注释明确 "the log remains the recovery source"）；客户端 `PendingSubmission` 也标注 "reload and reconnect rebuild the conversation from durable events alone"（`client/contract/snapshot.ts:41-48`）。附件收据与 requestId 由 `bindPrompt` 绑定，队列项被删除时 `retirePrompt(agent, rpcId)` 回滚（`commands.ts:502-508`）。空内容提交且存在可续跑的失败轮次时走 `agent.runMaintenance`，`MessageSource.kind='retry'`（`commands.ts:324-338`）。

`Agent` 句柄暴露统一的 `send(message, target, wakeup)` 与三个固定别名 `followup()` / `steer()` / `inject()`（`packages/core/agent/src/types.ts:111-147`）：

- `followup`：排入 `next-turn`，成为自己那一轮的**唯一**普通消息，并唤醒 driver；
- `steer`：排入 `next-step`，运行中在最近的步骤边界被消费；被 reject 的步骤让 steering 继续留在 inbox；
- `inject`：只为下一个 pre-step 排队模型可见上下文，**不唤醒** driver，且可能错过已领取批次的请求。

`Inbox` 是两条有序待处理列表 `nextTurn` / `nextStep`（`docs/subsystems/core.zh.md:284-348`），每条 `UserMessage` 有唯一 `MessageId`；`replace` / `remove` / `splice` 会记录规范化的持久 `agent/inbox/spliced`，拒绝重复 id。步骤边界上循环内部的 `ReactLoopInbox` 用纯删除 splice 领走「全部 next-step + 轮次边界上一条 next-turn」，再逐条发 `agent/inbox/claimed`；被 reject 的已领取消息既不是 discarded 也不是 `user/message`，轮次直接关闭。

`agent/pre-step` 是请求推导前唯一的 waterfall 监听器链，返回 `{kind:'reject'}` 或 `{kind:'enter', messages, startsRequestSeries?}`；进入步骤的批次是权威的，保留每条消息的 `id` 与 `source`。`agent/request-error` 在失败步骤关闭后、轮次关闭前运行，listener 可返回 `{kind:'retry'}` 接管恢复。

`turn/start` 没有 trigger 字段；取消原因是类型化的 `AgentCancelCause`（`user` / `parent` / `hook` / `disposed`），持久 `turn/end` 以 `{kind:'aborted', reason}` 记录结果。`cancel(..., {keepInbox:true})` 保留未开始的工作。`AgentStatus` 只有 `idle | running`，`running` 描述整个 driver 排空区间，可能跨连续排队轮次；`whenIdle()` 观察整个 agent 的静默，**不标识某条消息的结算**。

恢复以持久会话日志为依据，而不是界面是否已收到响应：`Session` 构造与 `buildForkSeed` 用 `session/end-seed` 区分继承前缀与本生命周期实时工作；崩溃遗留的开放轮次由 agent-loop resume 补 `interrupted` 关闭器，之前记录的事件保持完整（`docs/subsystems/session.zh.md:748-760, 772-780`）。

### 3.2 系统提示词：注册表、分段、渲染

DSH 不在某个函数里拼字符串，而是 `ctx.systemPrompt` 注册服务（`docs/subsystems/system-prompt.zh.md`）：

- `section(PromptSection)` / `context(PromptContext)` / `tools(provider)` / `variable(name, provider)` 由各插件在各自 scope 注册；`getSectionOrder(name)` / `getContextOrder(name)` 解析「服务集中持有的具名位置」，避免插件自定义数字。
- `PromptSection` 是只读注册约定：`name` 唯一、`order` 升序、同序按名称代码单元序；`text` 可以是静态串或按 `AssembleContext` 动态求值；`interpolate:false` 保留字面量；`complete?:true` 声明「我就是完整系统提示」，组装仍跑 waterfall 以解析工具/上下文/变量，然后把该段恢复成唯一段落，多个有效 complete 会让组装失败。作用域内同名段遮蔽全局段。
- `assemble(context)`：合并全局与 scoped provider → 分离工具参数 → 应用规范排序 → 跑 `system-prompt/assemble` **waterfall**（返回文本权威，但工具声明仍归 provider 所有）→ 恢复 complete 段。`refreshContext(assembly, context)` 在请求准入时刷新已接纳的动态 runtime-context 文本，section / tool / variable 的 provider 与 waterfall 不重跑。
- 工具 schema 由 provider 贡献（`ToolProviderResult.schemas` + `knownNames` 用于区分「配置名拼错」与「已知工具在此作用域被有意隐藏」）；`toolOrder` 配置可显式指定模型可见顺序，未列工具落在唯一 `<unlisted-tools>`（TOOL_ORDER_REST）位置，缺席则按名称字典序。模板变量由 `renderPrompt` 严格插值（`{{model}}` 等；`packages/core/system-prompt/README.zh.md:80` 明确 **`{{cwd}}` 不是提示词变量**，工作目录以 `required:true` 的 runtime context 进入 user 快照）。

内置段的顺序由集中常量表分配（`packages/core/system-prompt/src/index.ts:136-189`）：`HARNESS_IDENTITY=-1000`、`DEPLOYMENT_PERSONA_PREFIX=0`、各工具操作段 `TOOL_BASH=1000` / `TOOL_READ=1100` / `TOOL_EDIT=1300` / `TOOL_APPLY_PATCH=1350` / `TOOL_GLOB=1400` / `TOOL_GREP=1500` … `TOOLS_SDK=5000`、`MCP_SERVERS=3100`、`HARNESS_SOURCE=10000`、`DEPLOYMENT_PERSONA_SUFFIX=10200`；动态上下文另有 `WORKING_DIRECTORY=100`（required）、`SANDBOX_POLICY=110`、`APPROVAL_POLICY=115`、`HARNESS_SOURCE=200` / `WEB_SURFACE=210`。仓库贡献方通过 `getSectionOrder(name)` 取集中位置，外部插件可用任意有限数值；同名段在作用域层遮蔽而非重复（`packages/core/system-prompt/src/index.ts:191-200, 485-512`）。
- `PERSONA_PREFIX_SECTION` / `PERSONA_SUFFIX_SECTION` 是全局配置与带作用域贡献共享的段落命名；agent 作用域的 `deployment:persona-prefix` 可遮蔽全局 persona。

**系统提示如何到达模型**（关键差异）：`renderPrompt` 渲染后的文本由 agent loop 作为 **`system/message` surface 节点**提交——首步作为 surface **第 0 号节点**追加；渲染文本变化时原地替换；当已准备调用声明 `systemPromptUpdate:'in-history'` 时，在序列延续期间把非空更新**追加到已缓存历史之后**，由模型把「任意位置最新的 system 消息」读作有效提示词。空渲染会清空所有活跃 system 节点。也就是说 DSH 的循环请求**不设置** `GenerateOptions.system`，系统提示是「派生历史中的一条消息」，而不是请求字段（`docs/subsystems/llm-streaming.zh.md:807-811`）。

`PromptContext` 是对应的「动态模型上下文」，作为 durable user-role 快照；agent loop 仅在完整当前快照发生变化或被压缩移除时才把它记录在保留历史之后。`required:true` 在可选运行时上下文被抑制时保留必要贡献。

### 3.3 surface 与消息组装（DSH 的核心）

`Session` 是类型化 `SessionEvent` 的**仅追加日志，唯一真源**；LLM 消息历史 `deriveMessages()` 从日志**派生**，从不单独存储，回放即从同一组事件重新派生（`docs/subsystems/session.zh.md:5, 424-427, 669-707`）。事件自带单调 `seq` / `time` / 按 `type` 判别的 `data`；surface 变体额外带 `surfaceOp` 与 `sourceEventSeqs`。

13 种核心事件：`turn/start`、`turn/end`、`step/start`、`step/end`、`user/message`、`developer/message`、`system/message`、`assistant/message`、`assistant/attempt`、`tool/call`、`tool/result`、`request/header`、`request/context`、`session/end-seed`。其中**只有 5 种是 `SurfaceEventType`**（`system/message`、`developer/message`、`user/message`、`assistant/message`、`tool/result`），其余全部是仅日志事件，编译期禁止携带 surface 元数据。

`SurfaceOp` 只有两种：`'append'`（尾部追加，常规路径）与 `{op:'replace', startSeq, endSeq}`（用本节点替换 surface 上闭区间内的节点，用于压缩；`sourceEventSeqs` 必须覆盖所有被遮蔽节点）。`SessionSurface` 维护 `nodes` 顺序、`replaceGeneration`（位置替换代数）与 `contentGeneration`（含插件消息改写代数），纯尾部增长是 O(新增节点)，重写才重建。

`deriveEventMessage(event)` 的投影规则（`docs/subsystems/session.zh.md:698-707`）：

- `user/message` → 一条 user 消息，携带确切 `content`；**注入上下文（非 `user` 来源）也投影为 user-role 消息**，`source` 标明生产方，内容原样。文档明确列出三类：真人 prompt、`agent.inject()` 合成上下文（文件变更通知、子目录 `AGENTS.md`、skill 内容、cron 通知等）、目标续跑轮次。
- `assistant/message` → assistant 消息，含生成它的 provider/model、可选 adapter 私有回放状态、嵌入式紧凑 stream 与 `usage`；**内容为空的也会跳过**（max-tokens 截断且无内容仍记录该事件保存 stream/usage，但不进入模型 transcript）。
- `tool/result` → 一等 **tool-role** 消息，带结果内容与 `toolCallId`。
- `developer/message` → developer 角色，按对话顺序记录增量工具变更（`tool-addition` / `tool-removal` 内容块），`headerSeq` 指向定义这些工具的历史请求头。
- 其余事件一律不投影为消息；失败模型请求 attempt 因此能保留 provider usage 而不虚构 assistant message。

**请求头与路由**（`docs/subsystems/session.zh.md:183-226`）：

- `request/header` 携带 `EpochHeader`：`config`（provider / model / reasoningEffort / 采样标量）、`adapterDefaults`（哪些字段由确切模型的 adapter 默认值提供）、`tools`（已组装的 ToolSchema，权威顺序由 `toolOrder` 决定）。**明确禁止 `system` 字段**——系统提示属于 surface 节点 0。该事件是 log-only，不产生 LLM 消息。reason 为 `initial` / `resume`（每个 loop 实例边界）、`change`（请求变化）、`series`（显式开启消息序列或跟随 surface 替换），可带 `startsSeries`。`foldRequestHeader(events)` 取最新快照重建请求头，因此**每个对话请求都是日志的纯函数**。
- `request/context` 独立记录路由元数据（provider / model / `contextWindow` / `systemPromptUpdate`），只在 route、容量或系统提示更新模式变化时追加；它不参与请求重建，也不影响 header 相等比较。
- 已记录请求以「最新的 `user/message`（轮次首步）」或「上一步的 `tool/result`（后续步骤）」结尾。

**每步的捕获顺序与冻结**（`packages/core/agent-loop/src/agent.ts:289-323, 732-749`）：`preStep()` 先认领 inbox 批次 → `model.current()` 固定模型选择 → `tools.resolve()` 固定工具集 → `systemPrompt.assemble({modelSelection, toolSet})` 组装提示与工具声明 → 跑 `agent/pre-step` waterfall → 采纳决策。随后 `buildRequest()` 深冻 header 与 `session.deriveMessages()`，构造

```ts
request = markAgentLoopRequest(Object.freeze({
  ...header.config,
  messages: boundaryMessages,
  toolHistory: session.toolHistory(),
  ...(header.tools !== undefined ? { tools: header.tools } : {}),
  sessionId, signal,
}))
```

**没有 `system` 字段**；`signal` 保持可变。重试复用同一份渲染组装，不重复 `assemble()` / `agent/pre-step` / 用户准入（`packages/core/agent-loop/README.zh.md:120`）。这就是「pre-step 固定活跃工具与路由」的实质。工具增删时循环另追加一条 `developer/message`（`agent.ts:698-711`），其 `headerSeq` 指向定义这些工具的更早 `request/header` 事件；`request/context` 只在 route / 容量 / `systemPromptUpdate` 变化时追加（`:715-729`）。surface 节点 0 还受 `assertSystemHeadRewrite` 保护（`packages/core/session/src/surface.ts:485-504`）：覆盖系统头节点的替换必须本身是 `system/message` 且恰好覆盖单节点。

`request/header` 与尝试的真实关联键是**该 header 事件的 `seq`（`headerSeq`）**（`packages/llm/token-meter/src/measurement-projection.ts:44-48, 69-77`），持久侧另用 `(turn, step)` 配对（`usage-projection.ts:127-135`）；进程内 `attemptId = ${sessionId}:${attempt}`（`packages/core/agent-loop/src/assistant-stream.ts:24-47`）。

### 3.4 序列化到具体 provider

`GenerateOptions`（`docs/subsystems/llm-streaming.zh.md:667-709`）是一次完全组装好的模型请求：`provider` / `model` / `reasoningEffort` / `messages: RequestMessage[]` / `tools?: ToolSchema[]` / `toolHistory?: ToolHistory` / `temperature` / `maxTokens` / `stop` / `signal` / `sessionId` / `purpose`；`system?: string` **只服务于标题生成等一次性调用方**，loop 构建的请求不使用它。步骤准入时，waterfall 与准备过程在 `step/start` 之后、系统提示与已接纳用户批次提交之前运行；到达 `llm/stream` 的请求被深度冻结，并携带进程本地循环标识，避免观察者把单独记录的冻结辅助调用误认为对话请求。

`ContentBlockMap` 有 7 种块：`text` / `reasoning` / `image` / `file` / `tool-call` / `tool-addition` / `tool-removal`；工具结果不是块，而是一等 `ToolResultMessage`。`ToolSchema` 声明在 dsh-llm（而非 dsh-tools），因为它是每步请求组装的一部分。`AssistantProviderMetadata` 保存 provider/model 与 `replayState`（`ReplayEnvelope`），仅当历史与目标 provider 注册到**同一个 adapter 实例**时才传递，跨模型/跨 provider 转换由 adapter 自己负责，持久化内容始终权威。

适配器约定（`docs/subsystems/llm-streaming.zh.md:296-308`）：`usage` 在 `finish` 之前且之后无分片；工具 `arguments` 全程原始 JSON 字符串；成功/失败两条错误路径共用 `LlmFailure`；**一次适配器调用就是一次 provider 尝试，adapter 禁用库重试**；`streamIdleTimeoutMs` 默认 5 分钟；上下文溢出统一 code `CONTEXT_WINDOW_EXCEEDED`；空 completion 映射为可重试的 `EMPTY_RESPONSE`；每个 HTTP 请求带 `attributionHeaders()` 应用归属。`StreamChunk` 是封闭联合，`BlockAssembler` 是唯一的共享折叠实现；紧凑 `AssistantStreamRecord[]` 保留精确时间戳但不合并 token 边界，供回放、usage、遥测与首 token 计时使用。

**wire 层的具体形状**（`packages/llm/llm-deepseek/src/serialize.ts:57-169`，入口 `adapter.ts:119-154` 的 `POST {baseURL}/messages`）值得单独说清，因为它和 `GenerateOptions` 层不是一回事：

- `role:'system'` 的文本被取出来拼成**顶层 `system` 字段**（`:106-116,151,157`）；`in-history` 路由的中途 system 更新挂在 `systemUpdates`，由 `flushSystemUpdates()` 放在前一个 user/tool-result 轮次之后（`:83-89,124,130`）。
- `role:'tool'` 的结果被转成 **user 消息里的 `tool_result` 块**（`wireRole='user'`，`tool_use_id = toolCallId`，`:120-125`），并用 `pending` 集合严格配对：结果没有对应调用、调用没有紧随结果、历史以未配对调用结尾都会抛错（`:131-146`）。
- `assistant` 的 `tool-call` 变成 `tool_use`（`arguments` JSON 字符串解析成对象），`thinking` 带 replay signature；`developer` 的工具增删变成 `tool_addition` / `tool_removal` + `tool_reference`；`user` 的图片先输出 handle 文本再输出 image 块；连续同 role 消息合并 content。
- **工具 schema 是独立 wire 字段**：`options.tools.map(t => ({name, description, input_schema: t.parameters, defer_loading?}))`（`:160-167`），与自然语言提示里的 `tools:sdk` 段是两条独立输入。
- `llm-pi-ai` 路由（`packages/llm/llm-pi-ai/src/context.ts:148-169`）另把前导 system 合成 `systemPrompt` 槽，其余历史转 `messages`；对不支持中途 system 的路由，把 system 消息降级为 **user-role `<system-reminder>`**（`:232-241`）。通用层 `projectToolUpdates()`（`packages/llm/llm/src/content.ts:439-451`）会按路由能力移除或保留 developer 工具更新。另有 `llm-retry` 策略包。

### 3.5 Skill

`ctx.skills` 是**宿主 + 按 scope 分层的 provider 注册表**（`docs/subsystems/skills.zh.md`）：注册落入调用方 scope 对应层，读取时合并全局层与观察 scope 链，最近层同名直接胜出，rank 只在单层内裁决重名。本地发现 6 档 rank：`<projectRoot>/.dsh/skills`(100) → `.agents/skills`(200) → `customSkillDirs`(300) → `<dshHome>/skills`(400) → `<agentsHome>/skills`(500) → `bundledSkillDir`(600)；项目根为最近含 `.git` 的祖先。chokidar 监视目录变化，面向模型的 `write` / `edit` 观测也会同步失效目录；`SkillCatalogSnapshot.complete` 区分「确定的不存在」与「瞬时失败/发现期间持续变化」，**不完整快照不缓存**。

`SkillSummary`（name / description / whenToUse / invocation / source / provider / resourceBase）是与调用策略无关的摘要；`SkillInvocationPolicy` 把 `modelInvocable` / `userInvocable` 规范化为两个独立布尔值，本地 frontmatter 的 `disable-model-invocation` / `user-invocable` 映射到它。注册表**不缓存完整定义**，每次 `get()` 重新读取当前正文。

`dsh-tool-skill` 的会话目录约定（`docs/subsystems/skills.zh.md:227-233`）：

- 存活会话中第一个观察到可用 skill 或发现不完整的 `agent/pre-step` 注入**初始的持久 user-role `<system-reminder>`**；目录只含已排序的 `name` 与 XML 转义后的 `description`，**不含正文、路径、来源、提供方或路由提示**；`catalogDescriptionMaxLength` 默认 500。
- 后续每个模型步骤前应用精确的工具可见性，并把条目与完整性与日志中最新一条仍可见的目录消息比较；变化才提供持久的**替换目录**，删空时追加显式空替换；发现不完整时发布可用子集 + 警告 + `incomplete` 来源元数据；恢复后即使条目未变也重新发布；压缩隐藏了所有历史目录时，下一次观测重建当前目录。
- 模型工具 `skill({name})`：校验 kebab-case → 在策略无关目录里查摘要 → 加载前用 `isModelInvocable` 拒绝无权 skill → 按调用方 agent 的 cwd 重新读取完整定义 → 返回前再查一次策略 → 结果包含 `<skill_content name="...">`、`<skill_resources>`、`<skill_instructions>`；`resourceBase` 只按需解析显式引用的脚本/参考/资产，**加载结果不枚举 skill 目录**。仅修改正文会改变后续工具调用，而不生成目录消息、也不改写先前工具结果。
- 用户显式 slash 调用由程序展开；浏览器 `SessionSkillCatalog` 能在**不激活 Agent** 的前提下按 Session 的 cwd 与 preset 读取用户可调用条目。

一句话：**目录可见 ≠ 正文已加载**；目录是 durable user-role 消息，正文是工具结果。目录文案直接写明 `This catalog contains summaries only; do not infer or follow a skill's instructions until it has been loaded`（`tool-skill/src/index.ts:276`）。

几个容易忽略的精确机制：`digestCatalogEntries()` 用 sha256 对 `entries`（每项 `[name, description]`）+ `incomplete` 算摘要，`catalogHistory()` 从日志**倒序**找最新且仍在 `surface.nodes` 可见的目录消息，digest 未变就移除本轮重复候选、变化则**原位替换**目录消息（`tool-skill/src/index.ts:218-256, 344-399`）。用户 slash 手势由正则 `SKILL_GESTURE` 只在 `source.kind === 'user'` 的 text 块里识别（`:423-430, 439-452`），外部文本无法伪造；`disable-model-invocation: true` 的 skill **只**从该手势入口进入，目录 `filter(isModelInvocable)` 与 `skill(name)` 工具的两次策略校验都拒绝它（`:180-181, 230, 143-145, 150-152`）。

### 3.6 工程指令按目录增量

`packages/context/agent-instructions` 依据**实际触及的文件/目录**补入对应目录规则，而不是首轮把所有子目录规则预先塞进系统提示；这类增量上下文通过 `agent.inject()` 的 user-role 消息进入历史，`source` 标明生产方。配套还有 `harness-dev-context`（同时注册静态 section 与运行时 context 两份，`packages/context/harness-dev-context/src/index.ts:134-157`）、`sandbox-policy` / `user-approval` 贡献的 `SANDBOX_POLICY` / `APPROVAL_POLICY` 动态上下文，以及 `time-context`：**时间不是系统段，而是 `agent/pre-step` 注入的 user-role 快照**（`packages/context/time-context/src/index.ts:199-242`，文案 `Time sampled while preparing turn …` 见 `:110`），按 `refreshIntervalMs` 刷新。注入时统一用 `createUserMessage({source:{kind, form:'snapshot'|'instructions'|'catalog', sections}})`，因此 UI 折叠但模型照常看到一条 user 消息。本会话上下文里出现的「Time sampled while preparing turn 1, step N」正是这类注入的实例。

### 3.7 压缩与长输出

压缩是**可选能力 seam**，不属于 loop 主干（`docs/subsystems/compaction.zh.md`）：

- `compaction/start` / `summary` / `end` 三个事件都是**仅日志**，刻意不扩展 `SurfaceEventType`；摘要本身承载在另一条带 `surfaceOp:{op:'replace',startSeq,endSeq}` 的 `user/message` 上——这是压缩执行的唯一 surface 变更。锁括住整个操作，中途崩溃表现为「有 start 无 end」的可检测遗留锁，而不是虚假的完成。
- `CompactionTrigger` 只有 `pressure` 与 `context-overflow`；`compactIfNeeded` / `compactNow` / `compactRegion`；`compactNow` 作为轮次之间的 agent maintenance 运行，用独立的 `turn:null` 标记对，并在排队提示词从新表层派生前 flush。
- 压力压缩在 `agent/pre-step` 按已提交 header、在 `agent/request` 按已改变目标执行；摘要默认使用产生最新 assistant 消息的路由。选范围前可先调用 `ctx.toolResultPruner` 做确定性的头/中/尾剪枝，再经 `ctx.tokenMeter` 重新计量，甚至在不生成摘要的情况下推进 surface。失败请求的恢复在 `agent/request-error` 中运行，仅当 `replaceGeneration` 前进才返回重试动作。边界用 `toolPairingBalancedBefore/After` 保证工具调用/结果配对。源码上三条自动触发分别是：步间 `pressure`（`compaction-basic/src/index.ts:172-190, 334-389`，带阈值判断与 `compactionRetries` 循环）、模型切换压力（`:198-218`，失败抛 `MODEL_SWITCH_COMPACTION_FAILED`）、请求溢出恢复（`:228-272`，只认 `CONTEXT_WINDOW_EXCEEDED`，强制均衡缩减并只在 `replaceGeneration` 前进时 retry）；手动 `compactNow()` 走 `agent.runMaintenance`（`:425-477`）。摘要调用**复用当前会话自己的 system prompt、tools 与 messages 前缀以保住 KV cache**（`:275-282`）。`region.ts:471-523` 展示落地形状：`compaction/summary` 事件 + 一条带 `surfaceOp:{op:'replace'}` 的 user-role checkpoint，`sourceEventSeqs` 覆盖所有被遮蔽节点。
- `spill-policy/src/index.ts:99-127` 的顺序是「先 `spillStore.saveText()` 存完整原文 → 再 `retainContent()` 按预算保留原顺序首尾 + `[...]` GAP + 带 `SpillRef` / `retrievalHint` 的 footer」；任何失败都 catch 并**保留原始内联内容**，不把成功调用变成 `isError`（`:128-131`）。`util/output-retention` 只是纯库，`truncated` 只表示「retainer 因预算省略」，不等于上游不完整。
- 手动失败分为 `busy` / `cancelled` / `changed` / `summary` / `commit` / `persistence`；`changed` 与 `summary` 闭合失败尝试并持久化，不写摘要替换。
- 图片省略（`compaction-image-offload`）用 `image/offload` 事件 + 纯消息投影，按深度优先的确切图片位置选择目标；token meter 按**确切路由的请求图片定价**为保留图、占位文本、offload 分别计价。`spill-policy` 与 `spill-local` 对长输出「先留存，再向模型提供预览」；`util/output-retention` 负责留存。

### 3.8 循环与结算

一个 `step` = 一次模型调用 + 它请求的工具执行。请求准备在提示词组装前要求 `provider` 与 `model` 都存在；显式 `reasoningEffort` 只为该路由的首次请求提供初值，省略时由确切模型的 adapter 默认值填充；`maxTokens` 省略时在写 header 前填入确切模型的 adapter 默认值。

停止原因分两层：

- `FinishReasonMap`（模型响应）：`stop` / `tool-calls` / `max-tokens` / `aborted` / `error`（后两者带 `LlmFailure`）。
- `TurnEndReasonMap`（轮次终态）：`completed` / `aborted`（带持久取消原因）/ `blocked` / `error`（结构化 `LlmFailure`）/ `max-tokens` / `interrupted`（崩溃恢复合成）/ `forked`（fork seed 合成）。**只要轮次内任一步以 max-tokens 结束，整个轮次就是 `max-tokens` 而非 `completed`**，即使插件后续继续。

`assistant/attempt` 记录一次「没有提交 surface message 的模型尝试」——失败、重试、取消或流错但已到达结算的尝试，内嵌紧凑 stream 保留精确时间与使用量，**不伪造模型可见历史**；因此统计不能只数成功的 `assistant/message`。`agent/assistant-stream` 的进程内帧带 `attemptId` / `revision` / `turn` / `step`，`end` 帧的 `outcome` 区分 `committed`（指向已落盘的 `assistant/message` 或 `assistant/attempt`）与 `abandoned`。

---

## 4. ThinkRail：复用 Pi，补强准入、目录与结算

### 4.1 架构与提交

ThinkRail 是「围绕 `pi` agent 的高层客户端与编排层」（`architecture.md:13-28`）：engine host（`packages/server`，进程内 `createAgentSession`）持有 Pi、会话状态与持久化；wire（`packages/contracts`）是唯一耦合；UI（`apps/web`）是可独立发布的 React 客户端。客户端**hydrate-then-stream**：连接时先读 `project.list` / `workspace.list` / `session.list` / `session.getMessages`，再订阅 `pi.event` 实时增量，因此重载、第二个标签页、手机、host 重启都能重建同一份状态（`architecture.md:136-165`）。

提交经 `apps/web/src/chat/ChatView.tsx` 的 WebSocket：`performSend()`（`:588-617`）把附件转成 `images` 数组、`params = {sessionId, text, images?}`，再按 `behavior` 选方法——`steer → "session.steer"`、`followUp → "session.followUp"`、否则 `"session.prompt"`（`:601-608`）；非排队发送先 `appendUserMessage` 做乐观回显，失败时排队项把正文退回草稿（`:595-598, 609-616`）。`AgentSessionManager` 构造 Pi session 并按实时状态调度队列，用 `synchronizeQueuedLane` 在 `queue_update` 事件上按队列文本就近复用稳定 id，编辑/删除/插话用 `clearQueue` 排空后按原通道与顺序重投（本仓库 `vendor-provenance.md` THINKRAIL-002 记录了这套算法的设计参考）。

服务端还会按**实时** `isStreaming` 做二次裁决（`agentSessionManager.ts:2364-2370, 2415-2427`），因此前端指定的 steer / followUp 并非最终语义；三种 WS 方法在协议层参数同形（`wsProtocol.ts:1193-1204`），差别由服务端状态决定。队列同步 `synchronizeQueuedLane`（`agentSessionManager.ts:2257-2278`）用反向文本匹配保留稳定 id 与图片，`removeQueuedSession`（`:2568-2625`）以 drain + rebuild 无丢失重建，编辑/删除/插话都经这条路径。

### 4.2 系统提示与模型消息

`packages/server/src/agent/extensions.ts` 基于 **Pi 默认系统提示 + 工具指引 + 准入的项目资源**构造扩展；`SYSTEM.md` / `APPEND_SYSTEM.md` 由项目策略决定是否可用。扩展通过 Pi 的 `before_agent_start` / `context` 等钩子添加或改写模型上下文；Pi 从当前有效分支取历史与压缩条目，加当前输入，最后由 Pi 按实际 provider/API 序列化并流式执行。

源码上，`buildResourceLoader()` 把一组 `InlineExtension` 注入每个 session（`extensions.ts:433-451`）：`headlessSearchPolicy`、`reviewToolExtension`、`requestReviewExtension`、`setTitleExtension`、`continueInWorkspaceExtension`、`workspaceToolsExtension`、`oversizedImageGuard`、`skillCatalog`、`skillCarryover`，再加上 registry 扩展与 bundled factories；子进程只保留 `oversizedImageGuard` + `skillCarryover`（`:407-409`）。`withoutSpecRule()` 则在 `before_agent_start` 里按工作区开关删除 `SPEC_SECTION`（`:399-404`）。准入上下文经 `getAdmission: () => SkillAdmissionContext` 传入 `resolveSkillInputs()`（`:420-457`），因此**资源准入发生在 ResourceLoader 装配阶段，而不是模型请求阶段**。

关键的层次区分：`display:false` **只隐藏 UI 行，不影响该消息进入 `context.messages`**（`apps/web/src/chat/hydrate.ts:48-115` 对未知 `customType` 不建 turn；`skillCatalog.test.ts:225-231`、`skillCarryover.ts:255-256` 证明消息仍返回给 `context.messages`）。模型侧只取 `content`，`customType` / `details` / `display` 被丢弃；Pi 在序列化给实际 API 时把 `role:"custom"` 降为 `user`（该具体映射在 Pi SDK 内部，本地无 dist，标「未验证」），因此隐藏的 hint / 正文续接仍作为模型侧输入发送。而 `custom_message` 条目上的 `customType` / `display` / `details` 本身是**持久化 + UI + 宿主去重元数据**（`hintedSkills()` 读 `details.skills`），不是模型内容。这一点与 DSH 的「surface 事件 vs 仅日志事件」是同一类问题，但由 Pi 的会话条目类型而不是自定义 surface 契约表达。

### 4.3 消息组装（Pi 原生 + 扩展注入）

一次模型请求里，消息大致按此顺序由 Pi 与扩展共同形成：Pi 默认系统分段 → 扩展注入的项目指令/工具指引/技能目录/环境 → 有效分支历史（含 `compactionSummary` 与保留段）→ 当前用户输入（文本/图片）→ 显式 Skill 展开或注入的 `display:false` 消息 → 工具调用与结果（按调用 id 配对）。工具 schema 由本轮注册的工具集提供，最终形状由 Pi 的 provider adapter 决定；ThinkRail **不自己拼装 provider 请求**（`architecture.md` 的设计原则 "Influence by feeding, never by assembling"）。

### 4.4 Skill：准入 → 目录 → 检索 → 正文 → 续接

这是 ThinkRail 相对 Pi 原生最有价值的一层（`packages/server/src/agent/`）：

1. **准入** `skillAdmission.ts`：`SkillAdmissionContext` 含 `trusted` / `piResourceTrusted` / `acknowledged` / `disabled` / `disabledGroups` / `enabledGroups` / `otherAgentSkills` / `overrides`（`:5-14`，由 `admissionContextFor(project, overrides, otherAgentSkills)` 从项目持久字段装配，`:16-41`）。`decideSkill()`（`:50-63`）的判定顺序是：项目别名且项目未信任 → `untrusted`；项目别名但未出现在 `acknowledgedSkills` → `pending-ack`；逐项 `overrides['off'|'on']` → `disabled` / `load`；技能组未启用（含 `@plugins` 组）→ `disabled`；名字在 `disabledSkills` → `disabled`；否则 `load`。`sourceMayLoad()`（`:65-71`）用于来源级短路。被拒绝的 skill 不得通过任何路径回到上下文：准入过滤器 `skillsGate`（`extensions.ts:191-213`）作为 `DefaultResourceLoader` 的 `skillsOverride` 回调，对每个 skill 重新标注 alias 来源后只有 `decideSkill(...) === 'load'` 才保留——即**从 loader 的 skill 集合里物理删除**非 load 项；`skillCatalog.ts:261` 拿到的 `options.skills` 已是过滤后集合，因此目录、`skill_search`、hint、carryover 四条路径都只见获准集（`SPEC.md:1106-1107`）。每次 `reload()` 前还会 `settingsManager.setProjectTrusted(getAdmission().piResourceTrusted)` 重设 Pi 级项目信任（`extensions.ts:478-484`）：`SYSTEM.md` / `APPEND_SYSTEM.md` 是 **Pi 原生 context files**，可用与否由该 Pi 级信任门决定，ThinkRail 只负责把 `Project.piResourceTrust` 映射成这个 flag（`projectTrust.ts:23-31`、`SPEC.md:1574-1583`）。相比我们「`allowsSkill` 回调 + 文件级 SHA-256 授权」，ThinkRail 的准入更前置、更接近「策略」而非「逐次校验」。
2. **目录预算** `skillCatalog.ts`：`CATALOG_WINDOW_SHARE = 0.02`、`CATALOG_WINDOW_CEILING = 0.1`、`CHARS_PER_TOKEN = 4`、`SEARCH_DEFAULT_LIMIT = 8` / `SEARCH_MAX_LIMIT = 20`、`HINT_LIMIT = 3`（`:14-23`）。`catalogBudgetChars(model)`（`:32-40`）对未知/虚拟模型回落到 `SKILL_LISTING_MIN_TOKENS * 4`，否则 `share = max(MIN, contextWindow*0.02)`，取 `min(MAX, share, contextWindow*0.10)` 后乘 4 得字符预算；`budgetedSkillsSection()` 用二分在 `formatSkillsForPrompt()` 输出上截到预算内，并「names what it left out」。注入点是 `before_agent_start`（`:255-288`）：先确认 `read` 与 `skill_search` 工具可见，按 `${budget}\n${filePath\0description}` 做 memo key，再写 `options.sections.skills`；用户消息还会计算最多 3 项 `skill_hint`，以 `display:false` 的 custom message 返回（`:271-286`）。`rankSkills()`（`:42-55`）按 project → temporary → 外部来源（claude/codex/copilot/gemini）→ 其他分层排序。
3. **遗漏检索** `skill_search`：源码是 **BM25 风格打分**（`skillCatalog.ts:133-167`）——`idf = log(1 + (N-n+0.5)/(n+0.5))`，`(idf * freq * 2.2)/(freq + 1.2*(0.25 + 0.75*docLen/avg))`（即 k1=1.2、b=0.75），名称 token 在文档里重复 3 次加权，全名精确匹配 +10，低频词另记 `distinctive`；返回前按 `rankSkills()` 分层。默认 limit 8、上限 20；`before_agent_start` 另在历史尾最多提示 3 项明显匹配（`HINT_LIMIT=3`），以 `display:false` 的 `thinkrail/skill-hint` custom message 给出，**匹配提示不自动加载正文**。
4. **技能来源** `skillSources.ts`：Pi 原生 `.pi` / `.agents` 之外补充 `.claude/skills`、`.codex/skills`，保留 Pi 原生同名优先级与项目信任；`catalogBudgetChars` 对 `pi-virtual` 等未知窗口回落到最小预算。
5. **压缩续接** `skillCarryover.ts`：检查曾加载且仍获准的 Skill，**只在保留历史中已找不到完整正文时**补回，避免反复重放目录或历史工具调用。预算是双层且随窗口缩放的（`:16-43`）：`SKILL_CARRYOVER_SKILL_TOKENS=5000`（单项）、`SKILL_CARRYOVER_TOTAL_TOKENS=25000`（总量）、`SKILL_CARRYOVER_WINDOW_SHARE=0.1`，`carryoverBudget(model)` 取 `min(25000, floor(window*0.1))`；未知/虚拟模型返回 `undefined`（不续接）。恢复文本带 preamble 明确「压缩摘要了先前对话中已加载的 skill 正文，按最近加载顺序恢复；若某项标记 truncated，须重新读文件后再依赖缺失部分」（`:25-26`）。

### 4.5 压缩与结算

`AgentSessionManager` 的结算投影（`agentSessionManager.ts:1285-1325`）源码逻辑很能说明问题：`agent_start` 先清 `entry.lastSettlement = null`；`agent_end` **只**从 `event.messages` 倒序找最后一条 assistant，把 `stopReason` 与可选 `errorMessage` 存进局部变量 `terminal`（`:1289-1301`），随后 `projectSessionEvent(event, terminal)` 把它带进投影事件；直到 `agent_settled` 才 `entry.lastSettlement = terminal` 并 `recordSettlement(entry, terminal)` 持久化，同时刷新子代理/扩展工具、重载与 MCP 状态，最后 `terminal = null`（`:1307-1325`）。这正是「中途重试的错误不会直接成为最终结果」的实现：一次 `agent_end` 只是把候选终态挂在局部变量上，若后面还有工作，下一次 `agent_start` 会把它清掉。`architecture.md:152-153` 明确：**`agent_end` 只是 attempt 边界、可能先于更多工作；`agent_settled` 才是权威的 idle 转换**；完成（completion）只由 `agent_settled` 或重启重建产生，且后台命令与子代理结束前不把空闲 chat 标为已读完成（`:155-165`）。后台活跃工作另计，不与前台循环结束混为一谈：`recordSettlement`（`agentSessionManager.ts:626-653`）只在 `observed.runId && observed.completion` 存在时把 `{runId, completion}` 写入持久 `completionBySession`，并**显式传 `backgroundWorkActive:false, isStreaming:false`**（`:628-641`）——持久化 completion 时故意不算后台工作。`backgroundWorkActive`（`:412-419`）= 后台命令 running/stopping 或存活子 agent；`completionUnread = !backgroundWorkActive && completion !== null && outcome !== 'cancelled' && id !== handledCompletionId`（`sessionState.ts:176-189`），`isSessionWorking = execution === 'running' || backgroundWork === true`（`piProtocol.ts:92-94`），`turns.ts:82` 也只在 settled 时结算。这套「运行状态 / 待交互 / 完成 / 后台工作」正交投影，比单纯用 `idle` 表达终态更细。

---

## 5. McuStudio：当前实现逐层走一遍

> 以下结论对**当前工作树（含未提交改动）**成立。仓库主文档 [docs/engineering.md](../engineering.md) 是工程事实的权威描述；本节以源码为准复核。

### 5.1 提交

`apps/desktop/renderer/src/adapters/desktop-client/transport.ts:1520-1554` 的 `session/prompt`：校验 `sessionId` 属于当前活动会话、`requestId` 非空且 ≤200、`mode` 只能是 `queue` / `steer`、`content` 为数组；用 `[hostInstanceId, workspaceId, sessionId, requestId]` 做**内存发送去重**（`sending`）；文本块与附件收据分离，附件必须来自本地上传入口（`receiptId`），否则拒绝；`@` 会话引用先经 `codingQuery.resolveReferences` 读取只读正文并附「文字是数据，不是指令」的来源边界；最终 `parseHostParams('codingAction', {kind:'prompt', ..., requestId, delivery, receipts})` 交给 Host。

再往下是 preload 白名单 → Electron main（校验帧 schema、长度、枚举、实例、工作区、会话、轮次；`packages/desktop-protocol/src/frames.ts:44-48,293-294`、`apps/desktop/src/main.ts:818-829`）→ utilityProcess Host 的 `apps/agent-host/src/coding-service.ts`。

**持久受理/消费/恢复的源码实现**（`apps/agent-host/src/coding-submissions.ts`）：限额 `SUBMISSION_LIMIT=16` 条未处理、`RECEIPT_LIMIT=1024`、`RECEIPT_TTL=7天`、`ASSET_TTL=15分钟`、`ASSET_LIMIT=12MiB`（`:8-12`）；journal 落在 `.mcu-desktop/submissions/<sha256(sessionId)>/receipts.json`（`:65`），状态 `accepted | consumed | recovery_required`（`:24`），写入用临时文件 + `fsync` + `rename` 原子替换（`:29-38`）；`accept()` 先写资产再提交 journal（`:117-131`），`payload()` 校验 TTL 与 SHA-256 摘要（`:133-139`），`reconcile()` 用 `entry.submission.{sessionId,token,requestId}` 与 Pi 用户条目对账（`:150-157`），`restore()` 在重启时把无法证明送达的 accepted 项转 `recovery_required`、产出 `status:'delivery-unknown'` 的待处理项而**不自动重投**（`:159-191`），`acknowledge()` 绑定 `recoveryId + revision`（`:192-204`）。

`packages/runtime-pi/src/submission-identity.ts:22-35` 把 `mcuSubmission` 标记挂在**同一条 Pi 用户条目**上（注释说明单独元数据条目会留下崩溃窗口），并在 `context` 钩子发给模型前剥掉该标记、只保留 `role/content/timestamp`——这就是「提交标记不发送给模型」的实现。`coding-service.ts:1579-1643` 的 `submitRequest` 校验 ready/实例/会话/`requestId`，同 ID 异内容按 `inputDigest` 判 `request-conflict`、同内容按「已 consumed / 在 durableQueue / 在 dispatchedSubmissions」返回 `duplicate:true`，`awaitingRecovery` 时返回 `recovery-required`；**先 `journal.accept()` 再投递**（`:1617`）。`docs/engineering.md:150-152` 的产品描述与源码一致。

**边界**：`requestId` 是协议**可选**字段（`packages/desktop-protocol/src/coding.ts:22,113`），只在 DSH `session/prompt → codingAction.prompt → submitRequest` 主链贯通；兼容旧入口 `apps/desktop/src/main.ts:889-899` 的 `desktop:prompt` 只有 `text/attachments`，**不带 requestId**。旧 Pi 公共队列仍是纯文本、无 id、无送达回执（`coding-queue-recovery.ts:6` 注释「Pi has no atomic replacement or delivery receipts. Never roll back by replaying uncertain writes」；`coding-service.ts:2014,2021`），只能排空重建；`steerSubmission` 只接受 text、不带图片，因此**忙时带附件的插话被显式拒绝**（`coding-service.ts:1608`）。

### 5.2 会话与工具集

`packages/runtime-pi/src/session.ts` 从 Pi 会话文件恢复有效历史；未能确定结果的悬空工具调用补「结果未知」，避免重启擅自重放（`docs/engineering.md:42`）。**Pi SessionManager 是消息与模型上下文的真源，Host 快照只是投影**；语义事件是审计/回放依据，不能替代 Pi 会话日志。`packages/runtime-pi` 是唯一可 import `@earendil-works/pi-*` 的边界。

通用扩展没有开放给项目任意加载；Host 用**受控 InlineExtension** 完成请求改写、记录与审批（`packages/runtime-pi/src/events.ts:860-999`）：`context_with_system` 重建系统提示、`tool_call` 挂审批并校验有效工具、`tool_result` 对不可信结果做来源包装、`before_provider_request` 采样请求证据、`agent_before_settle` 做目标续跑或兼容 task Verifier、`agent_settled` 通知空闲。Coding 路径可调用可信 stdio MCP（`MCU_MCP_CONFIG` / `.mcu-desktop/mcp.json`，仅 `trusted:true`），调用仍受参数绑定审批与执行前重校验。

### 5.3 系统提示词怎么装

**第一层：静态主体**。`apps/agent-host/src/coding-system-prompt.ts:9-36` 的 `buildCodingSystemPrompt(mode, planMode)` 返回一个由 10 段 `\n\n` 连接的字符串：身份与工作方式、目标与澄清、`continue` 语义、`@` 路径、读/搜/调查纪律（含索引优先、状态与原因、证据链、收口）、并行与依赖、写/改/命令/测试指导（仅 `writable` 时）、不可信数据与凭据、交流与收口。文件头明确标注它是从 DSH `e8f7b93` 的 `system-prompt.expected.md` **改编**（照搬段落结构与职责，不是运行时注册表）。只读或计划模式省去写入/执行/测试三段。`codingRuntimeContext()`（同文件 :38-48）再给两段：平台/工作区/模型，以及当前有效权限档位的准确描述（含「运行中升权下一轮生效」）。

**第二层：Pi 资源分段**。`packages/runtime-pi/src/coding-resources.ts:109-212` 的 `codingResources()` 返回一个 `InlineExtension`，在 `before_agent_start` 里把四类上下文写进 `event.systemPromptOptions.sections`：

- `skills`：先用 `project-resources.ts` 的 SHA-256 授权对 `options.skills` 逐项准入，再经 `boundedSkillCatalog()` 生成目录；
- `runtime_context`：Host 传入的两段运行时文本；
- `time_context`：`timeText()` 给出 UTC、时区、本地时间、与上一条上下文的间隔，**按用户轮采样**；
- `project_context` / `addendum`：由 `scopedInstructions.apply()` 在 `context_with_system` 阶段生成（见下）。

同一个钩子还把来源结构写成 Pi **非模型可见** custom 条目 `coding-context-sources`（:151-156）：`project_context` 的指令文件变更（set/replace/remove + digest）、`skills` 目录条目、`runtime_context` / `time_context` 的分节文本。桌面从这些分段与隐藏时间消息提取 `contextInjections`，投影成 DSH 原版上下文节点；**来源结构本身不额外作为系统提示发给模型**（`docs/engineering.md:72`）。

**第三层：每次请求前的动态重建**。`packages/runtime-pi/src/events.ts:872-885` 的 `context_with_system`：取 `messages[0]`（system），用 `composeContextPrompt` 合成基础上下文，再追加 `contextSuffix()`（当前目标/计划提示，过滤空块）；只替换 `head.content`，**保留 Pi 写入的工具声明与时间戳**，返回新 messages。注释明确「同一次 prompt 内工具执行后的状态变化必须进入下一轮请求」。

`scoped-instructions.ts:32-83` 在 `context_with_system` 里按触及目录生成 `<project_instructions path="...">` 段，替换 system 的 `project_context` / `addendum` sections，并清除后续 system 消息上同名段；`coding-resources.ts:170-204` 同时处理**撤权**（把已撤权 Skill 从 system 的 `skills` 段摘掉）与**压缩续接**。

长轮次：`coding-resources.ts:205-211` 在 `turn_end` 且距上次采样 ≥10 分钟、本轮有工具结果时，追加一条 `display:false` 的 `coding-time-context` custom_message（内容声明「本次时间读数取代此前读数」），不逐步骤改动静态前缀。

### 5.4 提交给大模型的消息怎么组装

按当前源码，一次请求里模型可见的内容与顺序是：

1. **system 消息**：Pi 默认系统提示 + `buildCodingSystemPrompt` 的静态主体 + `runtime_context` + `skills` 目录 + `time_context` + 按触及目录的 `project_context` / `.pi/SYSTEM.md` / `APPEND_SYSTEM.md` + 当前目标/计划后缀。它由 `context_with_system` 每次请求重算，工具声明由 Pi 单独维护。
2. **有效分支历史**：Pi 从当前会话分支取消息；压缩过的请求含 `compactionSummary` 与保留段，未压缩历史仍可查看。
3. **当前用户输入**：文本块 / 图片块；`@` 路径只发送路径文字（文件内容不自动附加，`docs/engineering.md:86`）；会话引用附有限只读正文与来源边界；显式 `/skill:name` 由 Pi 在进入模型前展开（`parseSkillBlock`）。
4. **隐藏但模型可见的消息**：`display:false` 的 custom_message —— 长轮时间更新、目标续跑（`agent_before_settle` 追加的 `coding-goal-continuation`）、压缩后 Skill 正文续接（`coding-skill-carryover`）。它们经 Pi 转换为模型 `user`。
5. **非模型可见的 custom 条目**：`coding-context-sources`、`coding-scoped-instruction-sources`、`coding-skill-loaded`（加载元数据）、`desktop.model-selection`、消息反馈等，只作持久化/投影/对账。
6. **工具声明**：由本轮 Host **有效工具集**生成（`coding-service.ts:1066` 起 `createCodingTools`，按 `executionMode` / `planMode` / `allowsTool` 计算），经 `packages/runtime-pi/src/tools.ts` 适配为 Pi `ToolDefinition`；`tool_call` 钩子再用 `codingToolAllowed` 做执行入口的二次拦截（`events.ts:945-947`）。
7. **工具调用与结果**：assistant 的 toolCall 与 toolResult 按 `toolCallId` 衔接；命令结果先保存到 `output-store`，成功后才向模型给首尾预览 + 省略数量 + `read_output` 指引；不可信结果被 `wrapUntrusted` / `wrapExecCommandResult` / `wrapMcpToolResult` 包上来源边界（`events.ts:931-943`）。
8. **最后一步**：Pi adapter 针对选中的 provider / API 转成供应商格式。我们**不重建逐字节 HTTP**，也不落请求 headers、凭据、原始正文、图片或工具参数。

**版本化请求证据**：`packages/runtime-pi/src/events.ts:887-901` 的 `before_provider_request` 调用 `request-evidence.ts` 的 `createRequestEvidence()`，记录 `configuredRoute`（provider/api/model/effort）、`roles` 与 `blocks` 计数、`systemVersion`（system 内容与 sections 的进程内 HMAC）、`toolCount` / `toolSchemaVersion`（工具 schema HMAC）、`historyLeaf`、`compactionEntry`；`agent_settled` 时清空。它是**脱敏形状摘要**，用于把「同一次会话切模型/目标/工具集后的各次请求」区分开，不是可重放的请求。

### 5.5 Skill（当前已相当完整）

| 环节 | 实现 | 证据 |
|---|---|---|
| 发现 | Pi `DefaultResourceLoader` 管 `.pi` / `.agents`；`compatibilitySkills()` 在 Pi 优先级之后补 `.claude/skills`、`.codex/skills`（项目目录需 `projectTrusted`，用户目录尊重 `CODEX_HOME`），同名被 Pi 遮蔽 | `coding-resources.ts:55-95` |
| 准入 | 工作区外 `MCU_PREFERENCE_DIR/project-resource-grants.json`，按工作区绝对路径 + 相对路径 + 小写 SHA-256 授权；`resourceIdentity()` 做 realpath / 1 MiB / 内容 hash 校验；内容变更或删权使准入失效；权限档位不授予资源信任 | `project-resources.ts:15-42`、`apps/agent-host/src/preferences.ts:22`、`docs/engineering.md:74` |
| 目录预算 | `boundedSkillCatalog()`：`min(floor(window*0.10), clamp(floor(window*0.02), 4096, 8192))`，窗口未知用 4096；UTF-8 字节长度作保守代理（`budget*2`）；项目 Skill 优先；预算不足时整条省略并附 `searchGuide` | `skill-catalog.ts:6-27` |
| 遗漏检索 | `skill_search(query, limit≤8)`，名称命中权重 3、描述 1，确定性关键词排序，只返回名称与描述；检索也按准入与版本过滤 | `skill-catalog.ts:29-39`、`coding-resources.ts:250-263` |
| 正文加载 | `read_skill(name, path?, offset?, limit?)`：重校验准入与版本、重读当前目录定义、拒绝 `..` / 绝对引用 / `:` / NUL / 符号链接越界 / 二进制 / >1 MiB，单次 ≤2000 行、≤64 KiB，截断明确提示；`details` 区分 `skill-body` 与 `skill-reference`，完整正文带 `fullBody` + `version` | `coding-resources.ts:213-249` |
| 显式调用 | `/skill:name` 由 Pi 解析展开；`disable-model-invocation` 技能仅在显式调用后可读；`before_agent_start` 用 `parseSkillBlock` 记录显式载入 | `coding-resources.ts:122-138`、`:222` |
| 压缩续接 | `carrySkills()`：仅当存在 `compactionSummary` 时，从分支的 `coding-skill-loaded` 元数据取「曾完整载入」的 Skill，跳过仍能在保留段找到正文的，按版本匹配补回，独立 8 KiB 预算，以 `display:false` custom 消息插在摘要之后；不重放历史工具 | `skill-carryover.ts:25-54`、`coding-resources.ts:188-203` |
| 开关 | `MCU_CODING_SKILL_CATALOG_BUDGET=0` / `MCU_CODING_SKILL_CARRYOVER=0` 可分别关闭目录裁剪与续接，**准入检查仍执行** | `coding-service.ts:1057-1058` |

按目录工程指令：`scoped-instructions.ts:16-30` 只在 `read_file` / `list_files` 成功且返回工作区内路径时，把该目录及祖先（最多 32 层、累计 128 目录）记为已触及；`apply()` 按根→子顺序装配已授权规则，`AGENTS.override.md` 覆盖语义、同内容去重、合计 64 KiB 预算，并单独记录目录来源变更；**历史工具结果不重新触发规则**（`docs/engineering.md:76`）。

### 5.6 压缩、结算与权限

- **压缩**：沿用 Pi 默认阈值（启用、预留 16384 tokens、保留最近 20000 tokens，阈值结合当前模型上下文窗口计算），`/compact` 只在空闲会话调用 Pi 压缩（源码不传 `spec.compaction`，实际值取决于 `agentDir/settings.json` 现状，见 7.3 C7）；成功在 Pi 会话文件追加 `compaction` 条目，语义事件 `context.compacted.summaryRef` 指向该条目；取消或失败不产生成功事件（`docs/engineering.md:38`）。`events.ts:743-760` 把 `compaction_end` 映射为手动/阈值/溢出/未知原因，并引用实际压缩条目；`request-evidence.ts` 记录 `compactionEntry`。
- **结算**：`apps/agent-host/src/coding-service.ts:1051-1055` 在 `agent_settled` 写 `run.settlement = {turnId, ...result}`，`result` 含 `outcome` 与 `stopReason`；`run.state` 只在取消时置 `cancelled`，其余 `idle`。`apps/desktop/renderer/src/adapters/desktop-client/notifications.ts:40-49` 按 `failed` / `truncated` / `completed` / `cancelled` / 旧快照给出「本轮失败 / 输出达到上限 / 本轮已结束 / 本轮已取消 / 会话已结束」，并按 `turnId` 去重（:107-117）。`agent_before_settle` 负责 Coding 目标自动续跑（追加 `coding-goal-continuation` 隐藏消息并 `continue:true`）或兼容 task 的 Verifier；**基础 Coding 的 `done` 不由模型轮次结束推导**，兼容 task 仍只由 Verifier 批准（`docs/product.md:85-94`）。
- **轨迹标识**：`packages/runtime-pi/src/events.ts:364-441` 的 `ModelEventTracker` 每次实际循环生成独立 `cycleId`（`randomUUID()`），`logicalStepId = cycleId:turnIndex:stepIndex`、`attemptId = cycleId:turnIndex:stepIndex:attemptInStep`；`turn.*` / `model.attempt.*` / `tool.*` 共享 `turnId`、`cycleId`、`requestId`、`userMessageId`。测试 `apps/agent-host/tests/coding-usage.test.ts:106-107` 断言三次循环有 3 个不同 `cycleId`、4 个不同 `attemptId`。
- **权限**：`docs/engineering.md:160` 明确只读和计划均排除文件写入、命令、目标写状态与 MCP 工具，计划保留受控读取、检索、答问与 `exit_plan_mode`；运行中升权不扩大当前轮次权限，空闲切换重建工具集；逐调用授权绑定 Host/工作区/会话/轮次/Run/审批 ID 与实际参数哈希，执行前重校验，拒绝/超时/取消/迟到确认不执行（`events.ts:945-977`、`docs/engineering.md:64,92`）。

### 5.7 旧调研快照 vs 当前工作树（逐条复核）

| 旧快照的差距判断 | 当前工作树 | 证据 |
|---|---|---|
| UI 空闲不区分终态，通知误称完成 | **已补齐** | `coding-service.ts:1051-1055`、`notifications.ts:40-49`、`coding-usage.test.ts:17-22` |
| `attemptId` 复用 `runId` + 归零计数，无法横比 | **已补齐** | `events.ts:364-441` 的 `cycleId`/`logicalStepId`/`attemptId`；`coding-usage.test.ts:106-107` |
| 只读工具收口未覆盖 MCP / 目标写工具 | **已补齐（按文档）** | `docs/engineering.md:160`；需真实桌面/E2E 验收 |
| 缺逐请求有效路由/schema/上下文重写证据 | **部分补齐** | `request-evidence.ts`、`events.ts:887-901` 给脱敏形状摘要与 HMAC，不是可重放请求 |
| 压缩事件归成 threshold、token 字段名不符 | **已补齐（源码核实）** | `events.ts:743-767` 映射 `manual/threshold/overflow/unknown`，中止或无结果时发 `compaction-aborted/failed` 而不发 `context.compacted`，`beforeTokens` / `estimatedAfterTokens` 取真实 `tokensBefore` / `estimatedTokensAfter`；`docs/engineering.md:336` |
| 离线分析按裸 turn/step 去重、固定报 0 重试/错误 | **已补齐（源码核实）** | `scripts/analyze-coding-trajectory.ts:200-207, 263-268, 307-339` 用 `logicalStepId`/`cycleId` 生成 stepKey、标注 `stepEvidence`，DSH 侧把 `assistant/attempt` 计入 `modelAttempts` |
| 缺 Skill 目录预算、遗漏检索、项目资源准入、压缩续接 | **已补齐** | `skill-catalog.ts`、`coding-resources.ts:250-263`、`project-resources.ts`、`skill-carryover.ts`、`docs/engineering.md:74-78` |
| 未见同轮按实际触及子目录注入规则 | **已补齐** | `scoped-instructions.ts:16-30`、`:32-83` |
| 忙时附件与跨进程重送缺完整契约 | **已补齐（按文档）** | `docs/engineering.md:150-152`；带附件插话仍明确拒绝 |
| 非命令大结果缺统一受控取回 | **仍不足** | 只有命令 `output-store` + `read_output`；`docs/engineering.md:98`；旧实施计划 P2-09 |
| 性能对照不可比 | **仍不足** | `docs/engineering.md:248,320` 只有历史单次 + 3 次候选运行，未做同口径交错三次 |

---

## 6. 三方横向对比

### 6.1 主表

| 主题 | DSH | ThinkRail | McuStudio（当前工作树） |
|---|---|---|---|
| 模型上下文真源 | 自建 `SessionEvent` 仅追加日志，`deriveMessages()` 派生 | Pi SessionManager + 扩展注入 | Pi SessionManager + 受控 InlineExtension 注入 |
| 循环 | 自建 `agent-loop`（`Agent` 契约可替换） | Pi `createAgentSession`（进程内） | Pi（仅 `runtime-pi` 可 import） |
| 提交 | `Agent.send` + 双列表 inbox（`next-turn`/`next-step`）+ pre-step 决策 | WebSocket `prompt`/`steer`/`followUp` + 队列镜像 | DSH `session/prompt` → preload/Main → Host；`requestId` + 持久受理/消费/对账 |
| 系统提示 | 分段注册表 + order + waterfall + complete + `renderPrompt`；作为 `system/message` surface 节点 0 | Pi 默认 + 扩展通过钩子注入分段；`SYSTEM.md`/`APPEND_SYSTEM.md` 受项目策略控制 | 静态字符串（DSH 段落改编）+ 四段 `sections` + 每次请求 `context_with_system` 重算 |
| 系统提示更新 | 原地替换节点 0，或 `in-history` 路由追加新 system 节点 | 由 Pi 扩展按钩子改写 | 每次请求重算 `head.content`；不改写历史中的旧 system 消息 |
| 工具声明 | `request/header.tools` + `toolOrder` + `developer/message` 增量工具变更 | Pi 工具集 + 扩展 | Host 有效工具集 → Pi `ToolDefinition` → adapter；`tool_call` 再拦截 |
| 序列化 | 自建 `GenerateOptions` → `llm-deepseek/serialize` 或 `llm-pi-ai` | Pi adapter | Pi adapter（不重建 HTTP） |
| 隐藏上下文 | `user/message` 注入上下文（source 区分）、`PromptContext` 快照 | `display:false` custom message → 模型 `user` | `display:false` custom_message → 模型 `user`；非模型 custom 条目单独记录 |
| Skill 目录 | pre-step 注入持久 user-role `<system-reminder>`，变化时替换，压缩后重建 | 准入后按窗口 2%/4K–8K/10% 预算裁剪 + `skill_search`(BM25) + 尾部提示 | 准入后按同款公式裁剪（字节代理）+ `skill_search`（关键词打分）+ 整条省略提示 |
| Skill 正文 | 模型工具 `skill(name)` 按需加载，slash 由程序展开 | `read` / 显式调用 | `read_skill` 按需加载（含路径/版本/限额校验），`/skill:name` 显式展开 |
| 项目资源信任 | 分层 provider + scope 注册表、按触及目录注入 | `skillAdmission` 来源/信任/确认规则 + 项目策略 | 工作区外 SHA-256 文件授权 + canonical/版本校验；按触及目录注入 |
| 压缩 | 自建 seam：surface `replace` + `compaction/*` 日志锁 + 按路由定价 + 图片 offload + 工具结果剪枝 + spill | Pi 压缩 + `skillCarryover` 补回正文 | Pi 默认压缩 + 语义事件 + `carrySkills` 补回正文 + 命令输出 spill |
| 失败尝试 | `assistant/attempt` 内嵌紧凑 stream + usage，不伪造 surface | `agent_end` 保留原因，`agent_settled` 才是终态 | `model.attempt.*` 语义事件 + `settlement.outcome/stopReason` |
| 终态 | `TurnEndReasonMap` 7 类；`max-tokens` 优先于 `completed` | completion 只由 `agent_settled` 产生；后台工作另计 | `settlement` 五态 + `turnId` 去重通知；兼容 task 由 Verifier 判定 |
| 请求可重建性 | **是**（header + surface 纯函数） | 依赖 Pi 会话文件 + 服务端状态 | 部分（形状摘要 + HMAC + historyLeaf + compactionEntry），不可重放 |
| 形态 | 服务端/客户端 + 插件平台 + 多 Agent/team | Web/桌面客户端 + 服务端 host + worktree/spec graph/子代理 | 单 Agent Electron 桌面 + 独立 Host |

### 6.2 专题 A：系统提示词

| 维度 | DSH | ThinkRail | McuStudio |
|---|---|---|---|
| 生成方式 | 多插件注册有序段，集中解析 order | Pi 默认 + 扩展在 `before_agent_start` 写分段 | 一个函数拼静态串 + 扩展写 4 个 `sections` |
| 顺序控制 | `order` 升序 + 名称代码单元序；`toolOrder` 显式工具顺序 | Pi 分段顺序 + 扩展注入顺序 | 静态串内固定段落顺序 + sections 名；`context_with_system` 追加后缀 |
| 动态更新 | 渲染文本变化 → 替换 surface 节点 0；`in-history` 路由追加新节点；空渲染清空 | 扩展按钩子改写 | 每次请求重算 `messages[0].content`，保留工具声明与时间戳 |
| 作用域 | scoped 段遮蔽全局；agent preset 层 | 项目策略 / 准入 | 权限档位（只读/计划/工作区/完全）+ 目标/计划状态 |
| 变量 | `{{model}}` / `{{cwd}}` 等，`interpolate:false` 保字面量 | Pi 模板变量 / Prompt 模板 | 运行时文本直接拼入 `runtime_context` |
| 工具指引 | 段内 + `ToolSchema` 由 provider 贡献；`tools()` 注册 | Pi 工具指引 + 扩展 | 静态串按 `writable` 省略三段；工具 schema 单独经 Pi |
| 完整替换 | `complete` 段可作唯一提示段（兼容部署） | 项目 `SYSTEM.md` 可附加/覆盖 | 无等价物 |
| 增量工具声明 | `developer/message` 的 tool-addition/removal + `toolHistory` | Pi 工具集 | 无等价物；每轮重建完整工具集 |

### 6.3 专题 B：提交给大模型的消息组装（有序清单）

| 序 | DSH | ThinkRail | McuStudio |
|---|---|---|---|
| 0 | `system/message` → 派生为 `messages[0]`（system 角色） | Pi 默认系统消息 + 扩展分段 | Pi system 消息（静态主体 + `sections` + 目标/计划后缀） |
| 1 | 有效 surface 历史（`user` / `assistant` / `tool` / `developer`），按 `foldSurface` 顺序；压缩 replace 已遮蔽旧节点 | 当前分支历史（含 compaction 摘要与保留段） | 当前分支历史（含 `compactionSummary` 与保留段） |
| 2 | 本步 `user/message` 批次：真人 prompt / `inject()` 合成上下文 / 目标续跑，content 原样，`source` 区分 | 当前用户输入（文本/图片）+ `display:false` 注入 | 当前用户输入（文本/图片）+ 会话引用只读材料 + 显式 Skill 展开 |
| 3 | 隐藏但模型可见的动态上下文：`PromptContext` 快照、Skill 目录 `<system-reminder>`、子目录 AGENTS.md、时间等（均为 user-role） | 扩展注入的隐藏消息（转模型 `user`） | `display:false` custom_message：时间更新、目标续跑、Skill 续接（转模型 `user`） |
| 4 | 工具结果：`GenerateOptions` 层是 tool-role（`toolCallId` 配对），DeepSeek wire 层转成 **user 消息里的 `tool_result` 块**并用 `pending` 严格配对；`tool/result.meta` 只作 UI 展示、不进模型。工具声明在 `GenerateOptions.tools` / `EpochHeader.tools` → `tools[].input_schema`，**不在自然语言提示** | 工具结果由 Pi 组装；工具声明由 Pi 提供 | 工具结果（含 `read_output` 预览与来源包装）；工具 schema 由 Host 有效工具集经 Pi 提供 |
| 5 | `GenerateOptions` → adapter 序列化（system 字段不设） | Pi adapter 按 provider/API 序列化 | Pi adapter 按 provider/API 序列化；`before_provider_request` 另记脱敏形状摘要 |
| 证据 | `request/header` + `request/context` + surface 重建 | Pi 会话条目 + 服务端结算投影 | Pi 会话文件 + 语义事件 + `request-evidence`（HMAC/historyLeaf/compactionEntry） |

**共性**：三者都把「目录可见」与「正文已加载」分开；都允许隐藏消息进入模型上下文；都把落盘元数据与模型正文分层。**差异**：DSH 的每一条模型可见消息都对应一个带 `surfaceOp` 的持久事件，因而请求可重建；另外两家由 Pi 决定哪些 custom 条目转 `user`，产品侧只能靠扩展点间接约束。

### 6.4 专题 C：Skill 全链路

| 环节 | DSH | ThinkRail | McuStudio |
|---|---|---|---|
| 发现 | 分层 provider 注册表（host + scope）、6 档 rank、chokidar、不完整观测不缓存 | Pi 原生 + `skillSources` 补 `.claude`/`.codex` | Pi `DefaultResourceLoader` + `compatibilitySkills` 补同类目录 |
| 准入 | 注册表层合并 + `SkillInvocationPolicy`（model/user 可调用）；scope 遮蔽 | `skillAdmission`：项目来源/信任/确认规则 | `project-resource-grants.json` SHA-256 文件级授权 + canonical/版本校验 |
| 目录载体 | 持久 **user-role `<system-reminder>`**，变化时 pre-step 替换，压缩隐藏后重建 | 扩展写入 `skills` 分段 | `options.sections['skills']`（Pi system 分段） |
| 目录内容 | 仅 name + XML 转义 description（默认 500 上限） | 名称与描述，按预算裁剪 | 一行式索引 + 固定 guide + `searchGuide`，保留触发条件 |
| 预算 | 消费方自定 `catalogDescriptionMaxLength`（默认 500）；无窗口百分比预算 | `min(MAX_TOKENS, max(MIN_TOKENS, window*0.02), window*0.10) * 4` 字符，`MIN/MAX` 来自 `contracts`，`CHARS_PER_TOKEN=4` | 同款公式 `min(floor(window*0.10), clamp(floor(window*0.02),4096,8192))`，但用 `Buffer.byteLength <= budget*2` 作 token 代理，窗口未知 4096 |
| 遗漏检索 | 无专用检索（目录完整时无需） | `skill_search`（BM25） | `skill_search`（名称×3 / 描述×1 关键词打分，limit≤8） |
| 正文加载 | `skill({name})` 工具，重新读取 + 二次策略校验 | 按需读取 / 显式调用 | `read_skill`（准入/版本/路径/大小/行数/字符限额 + details 区分正文与引用） |
| 显式调用 | slash 由程序展开；冷 Session 目录不激活 Agent | `/skill:name` | `/skill:name`；`disable-model-invocation` 仅显式后可读 |
| 压缩续接 | 目录被压缩隐藏后由下一次观测**重建目录**（不补正文） | `skillCarryover`：只补确实丢失且仍获准的正文；双层预算 `min(25000, window*0.1)` tokens 总量 / 单项 5000 tokens，随窗口缩放，截断项明确提示重读 | `carrySkills`：只补不在保留段、版本匹配的正文，固定 8 KiB 总预算，超预算项直接跳过且无 truncated 提示 |
| 撤权 | scope/提供方失效，目录重发 | 被拒条目不得经任何路径回上下文 | 下一请求从 system `skills` 段摘掉已撤权条目；不追溯删除历史 |

### 6.5 专题 D：压缩、尝试与结算

| 维度 | DSH | ThinkRail | McuStudio |
|---|---|---|---|
| 触发 | `pressure` / `context-overflow`；`compactNow` 手动 | Pi 自动压缩 | Pi 默认阈值（reserve 16384 / keepRecent 20000）；`/compact` 仅空闲 |
| 落地 | `user/message` + `surfaceOp:replace` 遮蔽区间；`compaction/*` 仅日志锁 | Pi `compaction` 条目 | Pi `compaction` 条目 + `context.compacted.summaryRef` |
| 附加处理 | 工具结果剪枝、图片 offload、按路由图片定价、spill | Skill 正文续接 | Skill 正文续接、命令输出 spill；非命令大结果无统一取回 |
| 失败语义 | 6 类手动失败 + 遗留锁可检测 | `agent_end` 保留原因 | 取消/失败不产生成功事件；原因细分 manual/threshold/overflow/unknown |
| 尝试记录 | `assistant/attempt` 内嵌紧凑 stream + usage | `agent_end` 是 attempt 边界 | `model.attempt.*` 语义事件 + `cycleId`/`attemptId` |
| 最终结算 | `TurnEndReasonMap`，`max-tokens` 优先 | `agent_settled` 才发 completion，后台工作另计 | `agent_settled` 写 `settlement`，`turnId` 去重通知；task Verifier 独立 |

**一个容易误判的对比（也是我们反而更完整的一层）**：`runState` 这个命名在 DSH 上游并不存在（全仓只命中终端卡片的 CSS 类名）。DSH 用 `AgentStatus('running'|'idle')` + `SessionState{active,running,queue,pendingInput}` + 持久 `turn/end.reason` 三套表达，且明确 `running` 描述整个 driver 排空区间、可能跨多个排队轮次，`idle` **不能证明某条消息/某个轮次已结算**（`docs/subsystems/core.zh.md:200`）。DSH 的「本轮结束」提醒来自 `turn/end` 推高 `completedTurn`、再与 `readTurn` 和窗口可见聚焦状态比较的**进程内未读状态**（`packages/client/ui-session-status/README.zh.md:30, 40-47, 59`），文档直接写明「未读提醒不表示任务成功」；目标完成是独立的 `goal.phase='complete'` 状态机，**全仓没有 Verifier 实体**。

另外，上游 39163dd 与本机 asar 0.2.2-rc.3 中**都未找到「窗口失焦时 OS 系统通知提醒轮次完成、点击回到应用」的实现**：全仓唯一的 `new Notification` 用于强制更新安装提醒（`apps/desktop/src/update-attention.ts:42-55`），`apps/desktop/README.zh.md:78` 明确「关闭窗口不发送系统通知」。因此 McuStudio 的 `settlement` 五态通知 + 审批通知 + 前台抑制 + 点击聚焦，是**参考 ThinkRail THINKRAIL-006 由本产品自行实现的能力，并非从 DSH 移植的既有能力**；并且 `settlement` 按 `turnId` 绑定单次用户轮，在「本轮」粒度上比 DSH 的 `agent/status` 更精确。做差距分析时不应把这一层算成「DSH 有、我们缺」。

---

## 7. 我们少了什么、哪些不足

> 按「架构性 / 能力性 / 策略与信任 / 验证性 / 范围差异」分层。前四层是真实不足，第五层是产品取舍。

### 7.1 架构性差距（不能靠小补丁消除）

**A1　没有「请求可由日志重建」的一等契约。** DSH 的 `request/header`（调用配置 + adapter 默认值标记 + 完整工具 schema）+ surface（`deriveMessages()`）使「每个对话请求都是日志的纯函数」，系统提示变化只替换/追加 system 节点而不动 header（`docs/subsystems/session.zh.md:185-212`）。我们是三套记录：Pi 会话文件是消息真源、语义事件是审计依据、请求形状摘要是观测；三者靠 `historyLeaf` / `compactionEntry` / HMAC 关联，但**无法从持久记录重放「当时模型看到的确切消息序列」**。`request-evidence.ts` 只记录角色/块计数、system 与工具 schema 的进程内 HMAC、路由与叶 id（`request-evidence.ts:33-66`），刻意不落正文——这是正确的隐私取舍，但也意味着跨进程、跨会话、跨版本无法核对提示词内容本身。

还有一层更容易被忽略：**`context_with_system` 是请求时投影，不写回 Pi 会话文件**（Pi `runner.js:1001-1005`）。目标/计划动态段（`events.ts:873-885`）、子目录规则重算（`scoped-instructions.ts:72-82`）、撤权 Skill 目录（`coding-resources.ts:174-187`）、Skill 续接（`skill-carryover.ts:49`）都只存在于请求投影中；落盘历史里是 Pi 原始 section patch（`agent-session.js:1345-1346`）。因此**无法从会话文件逐字节重建「某次模型请求真正看到的 system」**，`contextPrepared`（`session.ts:265`）只在内存里留 `requestSystems` 供 UI 估算 token。DSH 恰好相反：渲染后的系统提示是持久 `system/message` surface 节点，每次变化都有带 `surfaceOp` 的日志事件。

**A2　系统提示是「每轮重算的字符串」，不是有序注册段。** DSH 有段注册表、`getSectionOrder` 集中位置、scoped 遮蔽、`complete` 段、waterfall 权威文本、`PromptContext` 快照语义与 `refreshContext` 准入刷新。我们只有 `buildCodingSystemPrompt` 的固定段落 + 四个 `sections` + 两个钩子改写。后果：扩展点少（部署方/第三方无法按 order 贡献段）、无法表达「某段就是完整提示」、动态上下文没有「快照变化才记录」的语义，只能每次重算整条 system。

**A3　缺少 `in-history` 系统提示更新与增量工具声明。** DSH 对声明 `systemPromptUpdate:'in-history'` 的路由把变化后的提示词追加到已缓存历史之后，配合 `developer/message` 的 `tool-addition` / `tool-removal` 与 `ToolHistory`，可避免改写首条 system 消息、对前缀缓存友好（`docs/subsystems/llm-streaming.zh.md:577, 73`）。Pi 1.5.0 的消息结构与 provider 能力没有等价物，我们每轮重建完整工具集与 system 正文。这在长会话与缓存命中上是有代价的，但**目前没有同口径数据量化**。

**A4　失败尝试的持久表达分散在两侧。** DSH 用 `assistant/attempt` 把「没有 surface message 但已结算的尝试」连同紧凑 stream 与 usage 作为一等会话事件保存，并明确「不能只数成功的 assistant 消息」。我们用 `model.attempt.*` 语义事件 + Pi 助手条目表达，重试/错误/取消的关联需要两套记录对账。离线分析器已经能按 DSH 的 `turn` / `step` 关联失败 `assistant/attempt` 与成功消息，并把 `modelAttempts` 计为 `assistant + attempts`，Pi 侧改用 `logicalStepId` / `cycleId` 生成 stepKey 并标注 `stepEvidence:'cycle'|'legacy'`（`scripts/analyze-coding-trajectory.ts:200-207, 263-268, 307-339`）——这是相对旧快照的实质改进；但两套口径仍不同构（`cycleId:turnIndex:stepIndex:attemptInStep` vs DSH 的 `headerSeq` / `request/header` reason / `AssistantStreamFrame.revision` / `(turn,step)` 与 surface 事件），横比时仍须单独标注口径。

**A5　上下文预算与计价不是按路由的一等能力。** DSH 的 `ctx.tokenMeter` 按确切模型路由给请求图片定价（保留图 / 占位文本 / offload 分别计价），compaction 的 pressure/overflow、保留与选段都按路由实际发送形式计量；另有 `spill-policy` 通用长输出留存、`compaction-tool-result-pruner` 确定性剪枝、`compaction-image-offload`。我们目前只有：命令输出的 `output-store` + `read_output` 分页、Skill 目录预算、规则 64 KiB 预算、Skill 续接 8 KiB。**非命令类大结果（搜索、MCP、大文件读取）缺统一的有界取回**（`output-store.ts` 只按 `toolCallId`，`coding-tools.ts:596-655` 只覆盖 `exec_command`，`tools.ts:64-92` 的 spill 只服务兼容 task/chat）；旧实施计划把它列为 P2-09，`docs/engineering.md` 也未声称已实现。此外图片以 base64 直接嵌在 Pi 用户消息 content 并写进会话文件（`coding-attachments.ts:78`、`agent-session.js:1525`），**没有外置存储 / `resultRef` / offload**；压缩触发用 Pi 本地 `estimateTokens` + `contextWindow - 16384`（`compaction.js:176`），不是按路由定价。

### 7.2 证据与可观测性不足

**B1　逐请求证据是脱敏形状摘要，不是可重放请求。** 已在 A1 说明。补充：HMAC 密钥是 `randomBytes(32)`，且**每次 `createHostExtension` 重新生成**（`request-evidence.ts:27`），`agent_settled` 即清空（`events.ts:901`），因此 `systemVersion` / `toolSchemaVersion` **跨重启、跨会话都不可比**，也不能反查「这一版 schema 具体是什么」，只有「本进程内是否变化」的语义。此外**没有独立的「上下文重写版本」持久标识**：改写前后差异、被改写的 section 名、改写原因（目标变更 / 撤权 / 触及目录 / 压缩）都没有逐请求关联字段（`request-evidence.ts:54-66`）。范围也要分清：`docs/engineering.md:336` 的「不存 HTTP 正文、凭据、图片或工具参数」指的是**请求证据**，而 Pi 会话文件本身存了图片 base64 与工具参数（那是消息真源）。

**B1b　provider 内部重试不可观测。** DSH 明确「一次适配器调用就是一次 provider 尝试、adapter 禁用库重试」，失败尝试落 `assistant/attempt`；我们没有等价的持久条目，连接错误等**未产生 assistant 消息的失败**只存在于语义事件，`analyze-coding-trajectory.ts:271` 的 `retries` 也只数 `auto-retry-start`；provider 内部的不可见重试仍是 0 / 未知。

**B2　压缩与续接的正确性主要靠单测，缺真实长会话样本。** `carrySkills` 依赖 Pi 的 `compactionSummary` 角色、`read_skill` 的 `fullBody` 标记和 `coding-skill-loaded` 元数据三点同时成立（`skill-carryover.ts:27-49`）；撤权重写依赖 `messages[0].role === 'system'`（`coding-resources.ts:176-186`）。这些都与 Pi 1.5.0 内部表示耦合，`docs/engineering.md:40` 也要求升级前核对事件类型与时序。缺真实压缩后继续开发的多轮样本证据（COD-15 只到单测/桌面待验收）。

**B3　三方统计口径仍不能完全对齐。** 我们已有 `cycleId` / `logicalStepId` / `attemptId`，分析器也已用它们去重并把 DSH 失败尝试计入（`scripts/analyze-coding-trajectory.ts:200-207, 307-339`），比旧快照的「按裸 turn/step 去重、固定报 0 重试/错误」明显更可信；但 DSH 的 `request/header` reason、`AssistantStreamFrame.revision`、`assistant/attempt` 关联键仍是另一套词汇，`docs/engineering.md:248` 也明确「不能拿 DSH 的 surface 估算值与本产品服务商用量比较」，两边分别走 Responses / Chat Completions。旧快照里的 214.35 / 424.44 秒、41 / 67 次尝试、73 / 111 次工具调用只能作为观察，不是因果实验。

### 7.3 策略与信任不足

**C1　项目资源准入是静态文件级授权，不是策略。** `project-resource-grants.json` 要求用户手工写 root + 相对路径 + SHA-256（`project-resources.ts:27-42`、`docs/engineering.md:74`），内容变更即失效，撤权**不追溯删除 Pi 已保存的历史**。相比 DSH 的分层 provider/scope 注册表与 ThinkRail 的 `skillAdmission`（来源类别、信任、确认规则），我们缺少按来源类别、会话、动态确认的策略表达，也无法表达「某类资源对某工作区永久信任」。这是安全上更保守的取舍，但运维成本与表达力是真实差距。

**C2　按目录规则的触发面与步骤边界不如 DSH 精细。** `scoped-instructions.ts:16-30` 只观察 `read_file` / `list_files` 的 `toolResult.details.path`；`find_files` / `search_files` / `exec_command` / MCP 触及的子目录不会触发规则注入。DSH 的 `agent-instructions` 触发集合是 `FILE_TOUCH_TOOL_NAMES = {read, write, edit}`（`packages/context/agent-instructions/src/index.ts:75-83`）：**它覆盖写路径但不覆盖目录列举**，两者都不覆盖搜索/命令/MCP，差异在集合不同而非谁更广。更实质的差别是时序：DSH 在 `step/end` 后异步重算投影，用 `inbox.prepend('next-step')` 把规则插到「已认领用户批次之后、driver 追加的 runtime context 之前」（`:311-328, 351-355`），基线 scope 只来自 `ancestorChain(projectRoot, cwd)`、增量只补 `descendantDirsBetween(cwd, touchedPath)`（`state.ts:283-284, 302-304`）；我们是 `turn_end` 观察 + `visited` 集合 + 下次 `context_with_system` 重写 system 段，粒度更粗。

**C3　Skill 目录的预算与检索是近似实现。** 预算用 `Buffer.byteLength(text) <= budget * 2` 作 token 代理（`skill-catalog.ts:13-14`），排序是「项目优先 + 原顺序」，检索是名称×3 / 描述×1 的关键词打分（`skill-catalog.ts:29-38`），而 ThinkRail 用 `*_TOKENS` 常量与 BM25，DSH 用目录描述上限 + 完整性与替换语义。大目录的召回质量、目录裁剪是否误伤唯一入口，**尚无真实模型样本验证**（`docs/engineering.md:80` 明确「单元测试不证明模型一定遵守策略」）。

**C3b　Skill 压缩续接的预算与提示不如 ThinkRail 精细。** `skill-carryover.ts:38-49` 是固定 8 KiB 总预算、无单项上限、不随模型窗口缩放，超预算的正文直接 `continue` 跳过；ThinkRail `skillCarryover.ts:16-43` 是 `min(25000, window*0.1)` tokens 总量 + 单项 5000 tokens 的双层预算、随窗口缩放，并在 preamble 明确「若某项标记 truncated，须重新读文件后再依赖缺失部分」（`:25-26`）。我们的跳过既不告知模型「有正文被省略」，也不提供重读指引，长会话里可能静默丢失操作指引。另外，目录预算我们以 `Buffer.byteLength <= budget*2` 反向代理 token，ThinkRail 用显式 `CHARS_PER_TOKEN=4` 与 `SKILL_LISTING_*_TOKENS` 常量，口径更可解释。

**C4　忙时带附件的插话仍被明确拒绝，跨进程恢复边界待验收。** `docs/engineering.md:152` 说「运行中的纯文本插话仍使用 Pi steering；带附件的插话明确拒绝」，队列重开与送达状态未知的处理靠 Host 队列镜像与确认版本，DESK-10 标注「未运行桌面队列 E2E」。

**C5　有效工具集与提示词的一致性仍依赖两层校验。** Host 计算有效工具集 → `tool_call` 钩子再拦截（`events.ts:945-947`），这是「执行入口兜底」而非 DSH 那种「pre-step 固定工具与路由、请求冻结后不可变」；审批不能替代工具准入（旧快照的 P0-03 正是此意）。只读/计划排除写工具、命令、MCP 与 `update_goal` 已回源码核实（`coding-service.ts:1012-1016, 1108, 1133, 1150-1156`），且 `session.ts:313-314, 370` 用 `projectTrusted: project === undefined` + `noExtensions:true` + 仅三个受控内联扩展，**不是**让项目任意加载扩展；但仍**缺真实桌面/可控 provider 的完整能力切换回归证据**。

**C6　`requestId` 与队列回执没有贯通所有提交入口。** 协议里 `requestId?` 是**可选**字段（`packages/desktop-protocol/src/coding.ts:22,113`），只有 DSH `session/prompt → codingAction.prompt → submitRequest` 主链带它；兼容入口 `apps/desktop/src/main.ts:889-899` 的 `desktop:prompt` 只有 `text/attachments`。旧 Pi 公共队列仍是纯文本、无 id、无送达回执（`coding-queue-recovery.ts:6` 注释「Pi has no atomic replacement or delivery receipts. Never roll back by replaying uncertain writes」；`coding-service.ts:2014,2021`），编辑/删除/插话只能「排空 + 重建」，而自建 `CodingSubmissions` 只保护主链。另有口径限制：`runId` 是 Host 实例常量（`coding-service.ts:1441-1442`），不能单独标识一次逻辑请求，必须配合 `turnId` / `cycleId`。

**C7　文档内部状态标记不一致，容易误读现状。** `docs/engineering.md:244,269-316` 的 HAR-01–06 任务清单仍是 `- [ ]` 未勾，而 `:318-320`「当前实现状态」明确写「代码与本地失败测试、定向回归已落地」；`docs/requirements/archive/2026-11-14-agent-lifecycle-implementation-plan.md` 仍标「状态：待实施」，但其列出的几乎全部测试文件已存在且为未提交改动。另外 `engineering.md:38` 的「Coding 不覆盖 Pi 自动压缩默认值」是「不覆盖」而**不是「保证启用」**：源码不传 `spec.compaction`（`coding-service.ts:1020-1171`），实际阈值取决于 `agentDir/settings.json` 现状，若该文件被写入 `enabled:false`（测试夹具就写过），自动压缩会被关闭。

### 7.4 验证性不足（不能把「已实现」当「已验收」）

- `docs/engineering.md:190-203` 的 DESK-01..11 当前实现状态表里，DESK-06/07/08/09/11 明确标注「未做桌面交互验收」，DESK-10「未运行桌面队列 E2E」。
- COD-18 真实模型双技术栈开发、COD-10 Windows 独立产物、安装包 E2E 均未由本次调研执行；仓库规则也要求桌面 E2E 只在用户明确要求时运行。
- HAR-06 同口径质量与性能评估：`docs/engineering.md:320` 记录的是「3 次真实候选运行 vs 历史单次基线」，并自述「不是同时刻的三次基线，质量仅完成关键符号与链路覆盖抽查，不等同于完整 rubric 或 HAR-04/06 验收」。没有交错三次、固定路由/API/模型/effort/权限/资源/初始历史的控制实验。
- 本次调研未发真实模型请求、未启动桌面、未运行任何测试；以上结论来自源码与文档。

### 7.5 范围差异（产品取舍，不列为缺陷）

多 Agent / agent-team / subagent、Agent preset 与 Cordis 插件平台、git worktree 工作区模型、spec graph 与 living specs、后台命令与子代理、schedule / remote Tailscale / 浏览器端冷会话 Skill 目录、DSH 的审批/提问/终端/文件预览等完整插件生态——本产品明确只交付**单 Agent Coding 桌面**（`docs/product.md:9-11`）。McuStudio 复用 DSH 前端与 Pi，而**不接 DSH Agent Loop、服务端与完整插件平台**（`docs/engineering.md:48`），因此不应把「没有 DSH 的事件溯源会话引擎」直接判为必须修复的缺陷；它同时是 A1–A5 这些能力差距的根因，需要在产品目标内权衡。

---

## 8. 建议方向（不是实施台账）

按「先让一次请求可解释，再降低长会话成本，最后才谈性能」排序：

1. **P0 · 把「一次逻辑请求」做成一等领域契约**：以 `cycleId` + `attemptId` 为主键，把请求形状（系统/工具版本、历史叶、压缩条目、有效路由）、响应/首内容/终态、工具调用与结果、结算串成一条可核对的记录；明确「可重建到什么程度」的边界，并评估 `in-history` 系统提示与增量工具声明在 Pi 1.5.x 上的可行性。不建议为此重写 Pi Loop。
2. **P1 · 补上下文工程的三块短板**：非命令大结果的统一有界取回（带完整性状态与分页）；按路由的 token 预算/计量口径；把按目录规则触发面从两个读工具扩展到可信的路径来源。
3. **P1 · 用真实样本验证策略**：大目录 Skill 检索召回、压缩后 Skill 续接、撤权后的下一请求、忙时附件与跨进程恢复、只读/计划能力切换；先固定可控 provider fixture，再谈真实模型。
4. **P1 · 完成同口径验收**：HAR-06 交错三次、固定全部条件的基线与候选对照；COD-18 双技术栈、桌面交互与 Windows 产物按用户明确授权另行安排。
5. **P2 · 有数据再优化**：通用 spill / 图片预算 / 工具结果剪枝，只在样本证明确有高成本输出类型后逐项加开关。
6. **明确不做**：移植 DSH 服务端会话引擎、引入第二套 Agent Loop、把范围扩到多 Agent 或插件平台。

---

## 9. 证据索引

| 主题 | 关键位置 |
|---|---|
| DSH 核心事件与 surface | `<DSH_UPSTREAM>\docs\subsystems\session.zh.md`（:5, :27-177, :183-226, :298-362, :669-707, :719-764） |
| DSH 系统提示 | `docs\subsystems\system-prompt.zh.md`（:9-96, :118-238）、`packages\core\system-prompt\README.zh.md` |
| DSH 循环与 Agent 句柄 | `docs\subsystems\core.zh.md`（:9-20, :57-222, :284-348, :385-415, :423-427） |
| DSH LLM 请求/序列化 | `docs\subsystems\llm-streaming.zh.md`（:13-163, :296-308, :431-476, :667-752, :805-873） |
| DSH Skill | `docs\subsystems\skills.zh.md`（:9-15, :64-81, :92-139, :188-233） |
| DSH 压缩 | `docs\subsystems\compaction.zh.md`（:9-23, :40-103, :145-205） |
| ThinkRail 架构 | `<THINKRAIL_UPSTREAM>\architecture.md`（:13-28, :136-165）、`packages\server\src\agent\SPEC.md` |
| ThinkRail Skill | `packages\server\src\agent\skillAdmission.ts`、`skillCatalog.ts`、`skillSources.ts`、`skillCarryover.ts` |
| ThinkRail 提交/结算 | `apps\web\src\chat\ChatView.tsx`、`packages\server\src\agent\agentSessionManager.ts`、`packages\contracts\src\piProtocol.ts` |
| 我们：提交 | `apps\desktop\renderer\src\adapters\desktop-client\transport.ts:1520-1554`、`docs\engineering.md:150-152` |
| 我们：系统提示 | `apps\agent-host\src\coding-system-prompt.ts:9-48`、`packages\runtime-pi\src\coding-resources.ts:109-212`、`packages\runtime-pi\src\events.ts:872-885` |
| 我们：消息组装/证据 | `packages\runtime-pi\src\request-evidence.ts:13-68`、`packages\runtime-pi\src\events.ts:860-999`、`docs\engineering.md:36, 72, 336` |
| 我们：Skill | `packages\runtime-pi\src\skill-catalog.ts`、`skill-carryover.ts`、`scoped-instructions.ts`、`project-resources.ts`、`coding-resources.ts:213-264` |
| 我们：结算/权限 | `apps\agent-host\src\coding-service.ts:1051-1058`、`apps\desktop\renderer\src\adapters\desktop-client\notifications.ts:40-117`、`docs\engineering.md:160` |
| 旧快照（待复核基线） | `docs\requirements\archive\2026-11-14-agent-lifecycle-comparison.md`、`...-implementation-plan.md` |
