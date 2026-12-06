# Pi 运行时边界

本页定义 `packages/runtime-pi` 对 Pi SDK 的唯一适配边界、语义事件、技能目录和压缩接入；进程关系与包职责见[总架构](../architecture.md#架构)。

## 所有权与恢复

循环、并行工具调度、SessionManager、ResourceLoader 和 Compaction 继续归 Pi，只有 `packages/runtime-pi` 引入 Pi SDK。`openHostSession` 的 `agentDir` 指向 stateRoot 的 `agent/`，保存会话、压缩设置和子智能体 delegation；`resourceAgentDir` 指向只读 Pi home（默认 `~/.pi/agent`，可由 `MCU_PI_AGENT_DIR` 覆盖），只加载全局 Skill、AGENTS 与 prompts，不写入 settings。现有 Pi 默认并行执行同一助手消息中的多个工具，不新增循环或并行执行器；兼容 task 的 ApprovalService、Verifier 和完成语义不随本页改变。语义事件记录审计元数据并关联 Pi 正文，不再复制一套完整消息历史；旧记录缺少采样不回填伪造时间。

当前代码已有四类上下文、来源持久化、技能目录与正文加载的区分，以及命令结果保存、`read_output` 和聊天/轨迹完整内容分页。Coding 通过 Pi 公开 provider 回调记录 `model.attempt.*`、`turn.*`、`tool.call/result` 语义事件；旧 `model.requested` 仍来自 `message_start`，仅作兼容，不作为请求起点。`read_file` 使用有界窗口，模型可见正文含真实路径、行号和继续读取位置。会话搜索与历史读取的上限见[桌面协议](desktop-protocol.md#查询与限额)。

## 语义事件

经 Pi 公开的请求与响应回调采样真实边界，接入首个非空增量；真实请求回调不可用的 API 标为缺采样，不修改 SDK 私有循环或用 `message_start` 补造。Coding 的工具开始/结束落语义事件并附调用 ID、耗时、结果状态、退出码、结果字节数及参数摘要哈希，不记录凭据或复制正文；兼容 task 已由 ApprovalService 记录的事件不得重复。

轮次、模型步骤、失败重试和工具结果使用 `runId`、`stepIndex`、`attemptId`、`toolCallId`、`toolName` 关联；结果持久化后才发布可恢复的完成引用，只有开始事件的调用保持未完成/未知。旧日志读取保留旧 hash 链验证，不覆盖历史事件。

## 技能目录

技能目录优先去除重复结构和不需要发送给模型的绝对路径，保留完整触发条件；不以固定首句字符数截断描述。正文仍由 `read_skill` 或 Pi 显式展开按需加载，来源记录区分目录、正文和引用。目录裁剪和正文续接的开关只影响注入，准入检查仍执行。Skill frontmatter 的 `description` 是唯一进入模型可见目录的摘要，使用与 system prompt 一致的技术语言；多语言触发词写在 `keywords:`，只供 `skill_search` 检索，不渲染进目录。

MCU 预设随 Host 加载 embeddedskills。Agent 用 `read_skill` 获取 Skill 正文和目录，再定位脚本，以当前工程为工作目录经 `exec_command` 执行。工作区模式可运行位于 Host 受信只读 Skill 根中的内置脚本，Host 提供的 `embeddedskills/tools.json` 也可只读访问。命令或必需路径被沙箱拒绝时，可带理由申请单次完全权限。Windows 下已确认使用 Ninja 的 CMake 配置与构建应按 GCC Skill 为每条受影响命令申请。退出码和日志保存在命令回执。Skill 脚本可将末次运行参数写入工程内的 `.mcustudio/embeddedskills`。 [安全与审批](../security.md#文件与执行) · [目录与依赖](../../apps/agent-host/resources/embeddedskills/README.md) · [来源和版本](../../vendor-provenance.md)

## 提示词变体与缓存边界

有路径授权的根 `AGENTS.md` 由 `context_with_system` 在请求 Provider 前读取。上下文只包含当前正文，来源记录跟踪新增、修改和清除。文件缺失、不可读或无法放入 64 KiB 的工程规则预算时，会话的上下文详情显示未加载及对应提示。授权条件见[安全](../security.md#会话上下文与资源)。

静态前缀由 `buildCodingSystemPrompt(mode, planMode, subagents, knowledgeEnabled)` 生成，只包含角色、任务循环、工具策略、知识路由（仅知识开启）、编辑/执行/验证策略（仅可写模式）、不可信数据与输出策略；不含时间、权限快照、当前目标、改文件列表或状态栏。评估基线枚举 6 个代表变体：`read-only`、`workspace-write`、`workspace-write+plan`、`danger-full-access`、`workspace-write+subagents`、`workspace-write+knowledge`。同一变体重复构建字节一致；动态内容通过 `contextSuffix` 和末尾 `agent_status` 消息在缓存边界之后追加。可写的工作区模式在每次模型请求附加当前普通命令审批策略。`pnpm evaluate:system-prompt` 输出逐变体 content hash 与 token 估算。

会话构建按 `firmware-workflow` 的操作指引加载工具链 Skill，通过 `exec_command` 运行相应脚本或原生工具。构建结果来自当前会话的命令回执和原生日志。 [会话构建指引](../../apps/agent-host/resources/embeddedskills/firmware-workflow/references/session-build.md)

预算不足时优先插入 MCU 主链路和知识 Skill，再考虑项目与其他 Skill。整条省略时提示 skill_search；中文查询支持短语和分词匹配，正文仍按名称读取。Host 按 MCU_PYTHON、PATH 中的 python、Windows py -3 或其他平台 python3 查找可用解释器，把解析出的解释器路径加入写入会话的运行上下文。会话内的脚本仍走现有命令权限。 [环境配置](../development.md#嵌入式工具环境)

## 只读子智能体

`packages/runtime-pi/src/subagents` 提供受控首版的子会话能力：`createSubagentService` 负责创建、运行、取消、并发排队和清理，`createReadOnlySubagentsExtension` 只向主 Agent 注册 `Agent` 工具。子会话是独立的 Pi `AgentSession`，使用父会话的 `cwd`、模型和思考等级，但不继承父对话、目标、计划、队列或项目上下文；子会话目录在父 `agentDir` 的 `delegation/<Host 会话 ID 的 SHA-256 前缀>/` 下，创建和删除共用同一安全目录名；旧布局从已确认的工作区根、新布局从 stateRoot 的 `agent/` 逐级拒绝符号链接/junction，并在创建前和递归删除前用 realpath 核对实际边界。

子会话以 `noTools: 'builtin'` 启动，只注入 `read_file`、`list_files`、`find_files`、`search_files` 四个只读 `ToolDefinition`；不注入写、执行、MCP、提问、计划、目标或递归工具。子会话使用 `SettingsManager.inMemory({}, { projectTrusted: false })` 和空的项目附加提示，不解析或安装工程设置的包，也不加载项目 `APPEND_SYSTEM.md`。首版只做前台运行：每父轮次按 Host `turnId` 最多 2 个 `Agent` 调用，父会话并发 1–2，`maxConcurrent=1` 时第二个调用排队，第三个调用在运行时直接拒绝；父信号连接到子 Pi 会话的 abort，运行中与排队中两条路径都会收敛。子会话最多 8 个模型轮次，达到上限在发出下一次 provider 请求前停止并标记 `turn-limit`。`MCU_CODING_SUBAGENTS=0` 默认关闭，`MCU_CODING_SUBAGENTS_MAX_CONCURRENT` 只接受 1 或 2。

`Agent` 工具仅接受 `subagent_type` 与 `task`；角色和参数边界见[产品要求](../product.md#子智能体受控首版)。结果携带 `childSessionId`、角色、状态、任务、用量和耗时；父会话只接收有界报告，子会话完整记录留在 delegation 目录。报告结构和 reviewer 的 diff 证据判据由角色提示约束，运行时不以关键词或格式检查替代内容审查；空回复按错误处理，正常返回不表示报告正确或父任务完成。错误与取消仍保存终态 details。子智能体没有独立的 Agent Loop 或会话真源，仍由 Pi 执行。

服务关闭时同步停止接收子会话，父会话关闭递增创建代次；资源加载和 Pi 会话创建两个异步边界后重新检查所有者。清理会等待在途创建结束，迟到的 Pi 会话先销毁再返回错误；新的父生命周期可以创建新子会话，历史子会话不重投。

`usage` 的输入、输出、缓存读写和成本是子 Pi 会话相对运行起点的增量，`turns` 是模型轮次数，`modelAttempts` 是实际 provider 请求数，`toolCalls` 按工具开始事件计数（含失败工具），`contextTokens` 是上下文估算，不能与累计 token 相加。`measured` 仅在每次请求都有非占位用量时为真；历史记录缺少新字段时保持未知。父会话界面统计仍只计父模型，离线分析的 `delegation` 单独输出父、子及合计，按 `childSessionId` 去重且包含失败/取消前消耗；缺记录不发布完整合计，未知价目不输出美元成本。评估入口见[开发运行](../development.md#子智能体灰度对照)。

## 压缩与会话

Pi SessionManager 是消息与模型上下文的真源，Host 快照只是投影；语义事件是审计/回放依据，不能用 Pi 会话日志替代。压缩默认值、`/compact` 调用条件和成功事件见[总架构的压缩说明](../architecture.md#架构)。桌面 `/compact` 在压缩进行中返回等待提示，并在首条回执前合并同一会话的重复命令；分支末尾已是压缩条目或历史过短时返回空操作说明，不把 Pi 的 `Already compacted` / `Nothing to compact` 当作请求失败，也不写入 `compaction-failed` 语义事件。真实摘要请求失败仍保留为失败。

## 请求证据

每次用户轮有 Host `turnId`；实际 Agent 循环、逻辑模型步骤和模型尝试另用 `cycleId`、`logicalStepId`、`attemptId` 关联请求、响应、用量和工具。Pi `agent_settled` 后发布最终结算，重试中途错误不覆盖结果。模型请求的版本化证据（`packages/runtime-pi/src/request-evidence.ts`，`version:2`）记录最终上下文角色及内容块计数、系统分段名与内容摘要、有效工具 schema 的摘要、可用的历史叶和压缩条目；`systemVersion`（`context_with_system` 投影视角）与 `wireSystemVersion`（`before_provider_request` 发射视角）分别记录，二者格式本就不同，不得凭其不等判定重写，重写只由 `noteRewrite()` 显式登记原因。摘要密钥来自工作区外的私有持久随机文件。桌面 Main 通过 `MCU_EVIDENCE_KEY_DIR` 注入 `<home>/secrets`，独立 Host 缺省回退到 `MCU_PREFERENCE_DIR`。缺少可用私有目录时使用进程内随机密钥并标 `keyEpoch:'process-local'`。持久密钥使同一会话跨重启可比，轮换后旧版本的可比性标为未知。`MCU_CODING_REQUEST_EVIDENCE_V2=0` 可回退到 `version:1`。区分配置路由与 assistant 报告的路由；请求证据不存 HTTP 正文、凭据、图片或工具参数（Pi 会话文件本身是消息真源，存有图片字节与工具参数）。压缩分别记录手动、阈值、溢出、未知原因与结果；仅有证据时记录实际压缩前值及估算后值，失败或取消不计作成功。

### 本地会话洞察

在仓库根运行下例。`--input` 指向 Pi 会话 JSONL，`--events` 指向同一会话的 `<stateRoot>/events/<Host 会话 ID>/events.jsonl`。命令将 JSON 写到标准输出，可用 `--output` 保存到指定路径。

```powershell
pnpm exec tsx scripts/analyze-coding-trajectory.ts --format pi --input pi-session.jsonl --events events.jsonl --insights true
```

`insights.turns` 按 Host 会话、运行和轮次归组。用 `startSeq`、`endSeq` 或 `seq` 回查语义事件。重复起点保留首次可用的 `startSeq`。洞察中的 `turnId` 由 Host 生成，用于关联同一轮的语义事件。改动历史与消息投影以 Pi 用户消息条目的 `entry.id` 标识轮次。

模型明细使用尝试结束事件报告的耗时、响应时间、首个内容时间和 token 桶，工具明细使用工具结果事件报告的耗时、状态和退出码。`scheduledDelayMs` 是 Pi 报告的计划重试等待。缺少采样时省略相应数值，缺少结算时状态为 `unknown`。没有 `turnId` 的重试和压缩事件只在同一 Host 会话与运行中有唯一未结束轮次时归入该轮，其余计入 `unscopedEvents`；压缩同时保留在 `insights.unscopedCompactions`，带 `seq`、`runId`、原因、结果和可用的压缩前后 token 估算，因此空闲时的手动压缩仍可回查。缺少语义事件文件，或旧日志、兼容 task 日志无法生成任何轮次时，`source` 为 `unavailable`，仍可查看原有汇总或 `unscopedCompactions`。轮次明细只输出结构化证据与定位 ID，省略正文和工具参数。 [分析脚本](../../scripts/analyze-coding-trajectory.ts)
