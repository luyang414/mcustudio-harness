# Agent 预设框架实施计划（阶段 1：标准模式 + MCU 开发）

- 状态：阶段 1 已实现并完成复核修复（单元、类型、构建与文档门禁通过；桌面验收待用户明确要求）
- 日期：2026-11-28
- 范围：预设框架、`standard` 标准模式、`mcu` MCU 开发模式
- 不在本阶段：知识库模式、模板开发模式、用户自定义预设、DSH Creator/插件作者能力

## 1. 决策记录

| 决策 | 结论 |
|---|---|
| 新会话默认模式 | 固定 `mcu`，包括 Host 启动时创建的首个空白会话 |
| 模式切换时机 | 首轮提交前的空白会话可切换，首轮正式受理后锁定 |
| 烧录前构建门禁 | Host 共享执行策略，两个模式均沿用现有判据 |
| 知识库与模板 | 两个独立预设，共享知识读取能力；整体后移，不在阶段 1 实现 |
| 知识库模式定义 | 创建/维护知识库包，不是 MCU 开发时的知识查询 |
| 知识库流程来源 | 后续采用“内置通用 Skill + 仓库规则显式授权” |
| 知识库命令权限 | 后续允许 `build/verify/test`，仍受当前权限和逐命令确认约束 |
| 模板读取知识库 | 后续单独设计，不在本阶段决定 |

## 2. 目标

交付一个会话级 Agent 预设框架，并让两个模式完整可用：

1. `standard`：使用现有通用 Coding 工具、资源和权限，复用 DSH 标准模式的界面入口。
2. `mcu`：当前 McuStudio MCU 开发组合，行为不回归。

框架要求：

- 一个 Coding 组合根、一个 Pi Agent Loop，不新增第二套运行时。
- 预设只决定 system prompt、工具、Skill/上下文能力；权限、模型、MCP 信任独立。
- 预设选择按会话持久化，重启、切换工程、fork 后仍可恢复。
- 首轮正式受理后预设 ID 不可变，模型、权限和资源按现有生命周期更新。
- 预设不能授予权限、信任或工作区外路径。

## 3. 非目标

- 不实现知识库模式和模板开发模式，只预留稳定 ID。
- 不支持工作区文件、YAML、插件或用户自定义预设。
- 不引入 DSH 的 Agent preset 插件树/YAML 执行模型。
- 不改变 Pi SDK、Agent Loop、Compaction 和 ResourceLoader。
- 不做多主 Agent、团队编排、后台子智能体或可写子智能体。
- 不自动运行桌面 E2E；按仓库规则仅在用户明确要求时运行。

## 4. 现状

当前 MCU 能力是隐式组合：

- `apps/agent-host/src/coding-service.ts` 当前统一装配 system prompt、embeddedskills、知识工具和 `mcu_peripheral_edit`。同一服务在工具审批前执行烧录前构建检查，并生成实时 MCU 证据投影。
- `apps/agent-host/src/coding-system-prompt.ts` 始终包含 MCU Skill 策略。
- `vendor/dsh-frontend/build.mjs` 对本地 Host 禁用 DSH 的 `ui-agent-preset` 注册。
- `apps/desktop/renderer/src/adapters/desktop-client/transport.ts` 的 `agentPresets/list` 返回空；`session/create` 只接受 `local-coding`；projection 写死 `agentPreset: 'local-coding'`。
- `docs/product.md` 当前明确声明“不展示 Agent preset 选择器”，本次需要更新产品基线。

因此阶段 1 的第一原则是：**先把现有 MCU 组合抽成 `mcu` 预设并建立回归基线，再加 `standard`。**

## 5. 总体结构

```text
DSH UI（预设 chip、会话头标签）
        ↓
desktop-client transport
  ├─ agentPresets/list
  ├─ agentPresets/select
  └─ session/create(sessionId?, agentPreset?)
        ↓
apps/agent-host/src/coding-service.ts
  ├─ AgentPresetRegistry（standard | mcu）
  ├─ 会话索引、首轮提交与预设切换
  ├─ 预设组合（prompt / tools / skills / evidence）
  ├─ 共享执行门禁
  └─ openHostSession（经 runtime-pi）
```

预设定义放在 `apps/agent-host/src/agent-presets/`，属于 Host 领域代码，不依赖 Pi SDK。`packages/runtime-pi` 不感知预设。

## 6. 预设契约

建议新增以下类型（名称可在实现时微调）：

```ts
type AgentPresetId = 'standard' | 'mcu' | 'knowledge' | 'template'

interface AgentPresetDefinition {
  id: AgentPresetId
  name?: string
  description?: string
  promptVariant: 'standard' | 'mcu'
  capabilities: {
    embeddedSkills: boolean
    knowledge: 'none' | 'query'
    peripheralEdit: boolean
    mcuEvidence: boolean
  }
}

interface AgentPresetView {
  id: string
  name?: string
  description?: string
  isDefault: boolean
  broken?: string
}
```

约束：

- 首版只注册 `standard` 和 `mcu`。
- `knowledge`、`template` 只保留 ID 和注册表位置，不进入 `agentPresets/list`。
- 预设定义是代码，不是工作区资源；工作区不能注入或修改预设。
- 预设不能携带权限、MCP 信任、项目资源授权、外部读取根目录或模型选择。
- 烧录前构建门禁由 Host 统一装配。
- 不可用预设返回明确错误，不静默降级。

## 7. 两个模式的具体组合

| 组合项 | `standard` | `mcu` |
|---|---|---|
| system prompt | 通用 Coding 骨架 | 当前 MCU 提示词 |
| dynamic suffix | 仅通用运行时上下文 | 通用上下文 + embedded Python/tool config |
| context suffix | goal / plan | goal / plan + MCU 外设编辑策略 |
| Skill 根 | Pi 用户级和已授权项目级 Skill | 同标准模式，追加 embeddedskills 和可用的知识 Skill |
| Skill catalog 优先级 | 无 MCU 内置优先级 | 当前 embeddedskills 和知识 Skill 优先级 |
| 知识工具 | 不注册 | `MCU_KNOWLEDGE` 可用时注册 |
| `mcu_peripheral_edit` | 不注册 | 知识可用且会话可写时注册，沿用审批 |
| 烧录前构建门禁 | 沿用 Host 共享策略 | 沿用 Host 共享策略 |
| MCU 证据投影 | 不启用 | 保留 |
| 通用文件/搜索/命令/plan/todo/goal/ask_user/后台任务 | 保留 | 保留 |
| MCP | 按现有用户信任启用 | 按现有用户信任启用 |
| 只读子智能体 | 按 `MCU_CODING_SUBAGENTS` 启用 | 按 `MCU_CODING_SUBAGENTS` 启用 |
| claim guard | 保留 | 保留 |
| 权限/模型 | 独立 | 独立 |

资源生效规则见下表。

| 来源 | `standard` | `mcu` |
|---|---|---|
| 应用随附 embeddedskills、嵌入式工具配置目录 | 不追加 | 沿用现有加载与只读路径规则 |
| 应用注入的知识 Skill 根，包括工程的知识 Skill 根 | 不追加 | 按现有知识开关、资源可用性和项目授权加载 |
| Pi 用户级 Skill | 沿用 Pi 用户资源加载 | 沿用 Pi 用户资源加载 |
| 项目级 Skill | 按现有 `projectResourceGrants` 校验 | 按现有 `projectResourceGrants` 校验 |
| 显式配置的只读根 | 沿用 Host 配置及原有用途 | 沿用 Host 配置及原有用途 |

主会话与只读子智能体分别按原有权限和工具边界消费路径。预设只控制应用附带的资源输入。两种模式都保留用户独立安装或项目显式授权的 Skill。

## 8. Prompt 拆分

`apps/agent-host/src/coding-system-prompt.ts` 改为“通用骨架 + 预设片段”：

- 通用骨架：`role`、`task_loop`、`working_rules`、`tool_policy`、`edit_policy`、`execution_policy`、`verification_policy`、`untrusted_data`、`output_policy`。
- `mcu` 片段：当前 MCU Skill 策略、知识策略、embedded firmware/build/flash 指导、MCU 示例。
- `standard` 片段：不包含上述 MCU 段落，只保留通用 Coding 指导。

建议把函数改为 options 对象，并在实现前先保存当前 MCU 输出作为 golden：

```ts
interface CodingPromptOptions {
  preset: 'standard' | 'mcu'
  mode: CodingPermissionMode
  planMode: boolean
  subagents?: boolean
  knowledgeEnabled?: boolean
}

export function buildCodingSystemPrompt(options: CodingPromptOptions): string
```

验收：

- `mcu` 在现有各权限、plan、subagents、knowledge 变体下输出与改动前逐字节一致。
- `standard` 不包含 `<knowledge_policy>`、`kb-*`、`references/session-build.md`、embedded Python、烧录/调试 Skill 指令。
- `standard` 仍包含 exitCode 检查、todo、后台任务、验证与证据边界。
- `standard` 收到 Host 的 `build_before_flash` 拒绝时可按原因处理，门禁始终由工具调用路径执行。

## 9. 会话与持久化

### 9.1 数据字段

- `CodingSessionSummary` 投影已保存的预设 ID 和不可用状态。仅合法旧行缺少字段时解析为 `mcu`。非法原值留在索引，协议只传结构化错误及可安全显示的 ID。
- `CodingView` 提供当前已提交的 `agentPreset`、预设名册和由 Host 派生的可选状态，例如 `agentPresetLocked` 和是否正准备首轮或重建。Renderer 使用投影判断可选状态。
- `CodingAction.createSession` 增加可选 `agentPreset`。打开指定空白并应用预设需要一次绑定目标的 Host 操作，可沿用 `switchSession` 扩展目标参数。
- `CodingAction.selectAgentPreset` 携带 `agentPreset`，沿用 Host 实例、工作区和会话的上下文校验。协议、IPC 与 Host 结果保留 §13 的可区分失败原因。

### 9.2 创建与切换

| 操作 | Host 行为 |
|---|---|
| `session/create` 无 `sessionId`，有预设 | 用请求预设创建新会话 |
| `session/create` 无 `sessionId`，省略预设 | 创建 `mcu` 会话 |
| `session/create` 有 `sessionId`，省略预设 | 打开指定会话，使用索引已保存的预设 |
| `session/create` 有 `sessionId`，请求预设与已保存值相同 | 打开指定会话并沿用其组合，空白和非空都适用 |
| `session/create` 有 `sessionId`，预设不同，目标仍可切换 | 以一次 Host 操作打开该空白目标并应用请求预设，复用空白切换校验与回滚 |
| `session/create` 有 `sessionId`，预设不同，目标已锁定 | 返回 `agent-preset/locked`，保留目标和当前活动会话 |
| `agentPresets/select` | 只修改当前可切换的空白会话。同预设直接成功 |

无目标请求仅可复用 Host 为本次启动准备且尚未交付的首个空白。Host 须确认它仍可切换、属于目标工程并且预设等于本次有效预设。省略预设时按 `mcu` 比较。其余已保存空白须显式指定目标才可打开。指定目标不存在、已不可用或不属于目标工程时，返回对应错误。

- `switchSession` 从目标索引读取并校验预设，再开始切换。目标预设不可用时保留当前会话。
- `forkSession` 在复制 Pi 历史前校验源预设，分支继承该预设及首轮锁定状态。源预设不可用时拒绝 fork。
- `selectModel`、权限变更等触发重建时读取当前已提交预设。原地资源刷新沿用当前 Pi handle 的资源范围。

### 9.3 首轮提交与切换

1. Host 在 service 内用同一个提交门协调首轮提交与预设变更。独立 `prompt` RPC、Coding action、带附件提交和自动继续等实际首轮入口都要纳入。带提交回执的入口在写入首轮受理记录前进入该门。切会话、切工程或关闭通过现有生命周期与该门协调，并在等待后复核 Host 实例、工作区和会话。
2. 首轮入口取得提交门后完成前置检查并进入 `turnStarting`。在 Git 基线和首轮受理完成前，UI 暂停选择，Host 暂停复用该空白。正式受理以首轮 run 的已提交受理记录或 Pi 已持久化的首条用户消息为依据，临时运行状态和待提交回执仅用于准备阶段。准备阶段失败或取消且确认未提交时，释放门并恢复可选。正式受理后锁定，后续更换返回 `agent-preset/locked`，重启仍按同一证据恢复锁定。送达未知时按现有提交恢复流程处理，该会话暂停切换预设。
3. 变更入口取得提交门后，在 ready、空闲、无 compact/refresh/finalizing 的条件下重新校验目标、预设可用性和首轮状态。保存原组合及会话状态，关闭受影响的会话，以候选预设重建。重建成功后，原子写入索引，再发布新预设和 ready 快照。准备和重建期间结合 Host 状态禁用可能重入的提交、切换和资源操作。
4. 重建或索引写入失败时，清理候选组合并重开原组合。索引保留旧值，草稿及附件按原会话保留。若原组合也无法重开，Host 显示 failed 并说明原因，禁止提交，重启仍从原索引恢复。打开指定空白并应用预设失败时，也恢复原活动会话或明确报告恢复失败。

提交门作用到首轮受理或切换提交完成，随后沿用已有运行、停止和结算机制。渲染侧的等待规则见 §11.2。

### 9.4 索引完整性与旧记录迁移

`coding-session-catalog.ts` 返回可区分的读取结果，并由 Host 启动、桌面目录和历史查询共同使用。

| 读取结果 | 启动与写入行为 |
|---|---|
| 索引缺失，且没有已保存会话的痕迹 | 初始化首个 `mcu` 空白，允许创建索引 |
| 索引缺失，能确认归属、ID 且会话早于预设功能 | 沿可验证的旧映射恢复为 `mcu`，成功后初始化索引，保留原 Pi 日志 |
| 索引缺失，有会话数据但无法确认旧映射或已保存预设 | 报告恢复失败，保留会话数据，等待恢复索引 |
| 索引有效，合法旧行缺少 `agentPreset` | 先在内存按 `mcu` 恢复，成功启动后可写回显式字段 |
| 索引有效，个别会话的预设未知或非法 | 保留该行和预设原值，标记该会话不可用。正常写入其他行时也保留原值 |
| 索引存在但不可读、JSON 损坏或索引结构非法 | 启动失败并显示原因。跳过默认会话构造和索引写入，修复后重启 |

启动阶段仅初始化缺失索引或在成功启动后写回合法旧行的迁移。若请求激活的会话预设不可用，报告 `agent-preset/unavailable` 并保留其目录行。桌面仍能列出同工程的有效会话，用户选中后走可信的指定会话启动入口。预设数据迁移沿用开工时确定的 `stateRoot/config/sessions.json` 布局，保留 Pi 日志字节，不扩大旧工作区目录迁移范围。会话导出的预设字段可后续接入。

### 9.5 默认值

- 安装默认预设为 `mcu`。`preferences.json` 的 `defaultAgentPreset` 可设为 `standard` 或 `mcu`，Host 只读；省略预设的新建请求和首次启动空白使用该默认，缺失或不可用时回落 `mcu`。
- 名册中恰好一项标记 `isDefault: true`，设置页可切换新会话默认；Creator 和自定义预设仍在范围外。

## 10. Host 组合改动

`coding-service.open()` 使用本次打开已校验的预设。常规重开取当前会话的已提交值，预设变更时按 §9.3 接收候选值。

- 按 §7 装配 `buildCodingSystemPrompt`、`dynamicSuffix`、`contextSuffix`、`skillPaths`、目录优先级、知识工具及 `mcu_peripheral_edit`。
- 工具注册和 `allowsTool` 使用同一个外设编辑可用性判定，同时保留 `writeTools` 的写权限检查。嵌入式 Python 探测和工具配置注入随 MCU 组合启用。
- 知识工具及应用注入的知识 Skill 只进入 MCU 会话。工程级知识设置、浏览和绑定保持原有独立入口，关闭会话仍清理已分配的知识句柄。
- `codingToolGuard` 与 `codingClaimGuard` 随两种组合装配。烧录前检查沿用 [安全契约](../../security.md#文件与执行)及现有命令识别、构建入口、本轮成功构建回执和编辑失效规则。
- 实时快照、`coding-session-queries.ts` 的 `history` 和 `recordContent` 通过同一预设判定，按各自目标会话决定是否传入 MCU 证据 scope。通用命令回执仍可查阅。

## 11. DSH UI 与 transport

### 11.1 构建覆盖

- 将 `vendor/dsh-frontend/build.mjs` 中针对本地 Host 的整段禁用改为定向覆盖，保留原注册图和本地来源解析。
- 只注册：
  - `conversation.hero.agentPreset` chip
  - `conversation.session.header.actions` 标签
  - `settings.section` 的内置预设设置页（名册、组合查看、新会话默认）
- 在本地构建覆盖中裁掉：
  - `plugins.add.actions` 的 Creator/插件入口
- Host 名册仅返回 `standard` 和 `mcu`。

### 11.2 transport

`agentPresets/list`：

- 从当前 `coding.agentPresets` 读取名册。
- `standard` 不返回 `name`/`description`，让 DSH 使用内置本地化文案（标准模式）。
- `mcu` 返回中文名称和描述；后续可补八语言字典。

`agentPresets/select`：

- 校验请求预设，将 DSH `agentId` 解析成所属工程和会话，再用当前 Host 实例、工作区和会话上下文调用 `selectAgentPreset`。
- 成功时等待相同上下文的订阅快照确认已提交的预设，再返回 preset ID。失败使用 §13 的错误映射。

`session/create`：

- 按 §9.2 转发新建或指定目标请求，保留现有 `cwd` 拒绝逻辑。跨工程时校验指定目标的成员关系和预设，再进入目标工程的 Host 生命周期。
- DSH 新建只选择与有效预设相符且仍可复用的空白。本地 `restoreBlank` 仅传目标 `sessionId`，由 Host 读取已保存预设。Host 返回 `agent-preset/unavailable` 时，DSH 显示错误并终止恢复。

`session/prompt`：

- DSH hero 尚未绑定会话时，将暂存选择随本次创建传给目标 Host，或在绑定后等待选择落地再发送。选择只属于当前新会话流程，切工程或切会话后丢弃过期绑定。
- 已绑定时 transport 按 Host 实例、工作区和会话跟踪在途选择。发送等待同一上下文的选择和快照确认。成功后按已提交组合发送。失败或上下文失效时保留草稿和附件，显示失败原因。如果 prompt 已先进入 Host，则按 §9.3 决定首轮是否正式受理以及后到的选择是否锁定。

`sessionRows` / `sessionProjection`：

- 活动行和会话头使用 Host 已提交的 `coding.agentPreset`，移除 `local-coding` 占位值。等待首轮受理或预设重建时，活动行的可选与可复用状态由 Host 投影决定。
- 同工程的非活动行和跨工程的 `cachedRows` 都携带索引中解析出的预设与可用状态。`activeCoding` 合并时以当前 Host 投影为准，避免目录旧值覆盖新预设。

### 11.3 交互结果

- 新会话默认显示 `mcu`。
- chip 可选 `standard` 和 `mcu`。
- 首轮准备期间暂停选择，正式受理后隐藏 chip。会话头显示已提交的模式。
- 选择失败显示原因，保留草稿并展示实际仍生效的模式。回滚也失败时展示 Host 的 failed 状态。
- 重启后 chip/标签显示恢复后的模式。

默认值和设置范围见 §9.5。

## 12. 权限与安全

- 权限档位、执行审批、MCP 信任、项目资源授权、模型和凭据按现有机制生效。预设变更沿用这些独立授权，不新增工作区外路径。
- `standard` 排除 MCU 组合注入的路径和知识 Skill。Host 显式配置的只读根仍按 §7 生效。
- 烧录前构建门禁在审批前运行。两个模式对没有本轮成功构建回执、构建后已改源码的已识别烧录请求使用同一拒绝判据。没有已知构建入口时按现有行为继续检查其余执行限制。
- 未知预设或坏索引按 §9.4 和 §13 处理。MCU 可选知识资源缺失时沿用现有知识能力的不可用提示。
- 后续模式如需新的仓库规则或外部根目录，单独设计显式授权。

## 13. 失败语义

| 场景 | 行为 |
|---|---|
| 显式请求的预设格式无效或 ID 未注册 | 分别返回 `agent-preset/invalid` 或 `agent-preset/not-found`，保持当前状态 |
| 指定会话保存的预设未知、非法或不可用 | 优先返回 `agent-preset/unavailable`，即使请求同时传了这个 ID。保留该会话 |
| 首轮已正式受理 | 拒绝更换预设并返回 `agent-preset/locked` |
| 首轮尚在准备，或 Host 正切换、重建 | 等待状态确定后重验，或明确返回忙。只有正式受理后才返回锁定 |
| 重建或索引写入失败 | 按 §9.3 回滚并返回具体原因，原组合重开失败时发布 Host failed |
| 索引无法读取或校验 | 显示目录失败，保留原文件，修复后重启 |
| 已选目标不再属于当前操作上下文 | 拒绝请求或丢弃迟到结果，保留所属会话的草稿 |
| fork 源预设不可用 | 返回 `agent-preset/unavailable`，不复制或登记分支 |

## 14. 测试计划

### 14.1 单元/集成测试

| 范围 | 重点 |
|---|---|
| 预设注册表 | 内置 ID、可用性、未知 ID、保留 ID 不出现在名册，只有 `mcu` 标记为默认 |
| Prompt | MCU golden 逐字节不变；standard 无 MCU 块；两个模式各自稳定 |
| 工具组合 | standard 无 `mcu_knowledge`/`mcu_reference`/`mcu_peripheral_edit`；MCU 保留 |
| Skill 和路径 | 在同一 Host 的空白会话切换前后，实际调用 `skill_search` 和 `read_skill`。MCU 内置 Skill 仅在 `mcu` 可见可读，用户 Skill 和已授权项目 Skill 在两种模式均可读，未授权项目 Skill 始终不可见。原地 `refreshResources` 后重复验证。检查两个模式从用户配置获得的显式只读根一致，标准模式不继承随附根 |
| 知识 | standard 在 `MCU_KNOWLEDGE=1` 下仍无知识工具；MCU 现有知识测试通过 |
| 共享构建门禁 | 用可控执行器分别验证 `standard` 和 `mcu` 的工具目录区别。没有成功构建、构建后更改源码时，已识别烧录均在审批和执行前拒绝。成功构建且未改源码、没有已知构建入口时，均能进入后续现有权限检查 |
| 会话语义 | §9.2 请求矩阵，包括 MCU 非空会话上新建 `standard`、不匹配的活动空白不被改写、匹配的启动空白仅交付一次、指定目标失败保留当前会话。同预设空白选择不重建 |
| 首轮并发 | 确定性挂起选择重建、Git 基线和目标 Host 切换，验证选完立即发送、独立 prompt 先进入、首轮受理前失败或取消、切工程或会话时丢弃迟到结果。核对第一轮实际工具目录、已提交预设与界面投影，依据提交回执检查是否发过消息 |
| 持久化与恢复 | 首个空白固定 `mcu`，重开恢复 `standard` 和 `mcu`，fork 继承预设及锁定。分别注入候选重建失败、索引写入失败和原组合重开失败，验证文件旧值、Host 状态、草稿和重启结果 |
| 索引完整性 | 缺索引的首次启动、可确认的旧会话恢复和无法判定原预设的会话、旧行缺字段、显式未知或非法预设、坏 JSON、不可读、非法结构。验证不可用行保留，损坏索引字节未被改写，修复后重启可选有效会话 |
| 实时与历史投影 | `standard` 实时和上翻历史均无 MCU 摘要。以另一个预设为活动会话时查询目标历史，验证 `mcu` 证据及原命令回执可打开。覆盖 `history`、`recordContent` 和重启 |
| transport / DSH | list/select/read、§9.2 创建和恢复分支、在途选择的等待和失败保留草稿、跨工程缓存、旧目录更新后实时值优先、错误码及恢复不可重试。确认 chip、标签和设置页读真实 Host 快照，Creator 无入口 |

候选测试文件：

- `apps/agent-host/tests/agent-presets.test.ts`（新增）
- `apps/agent-host/tests/coding-system-prompt.test.ts`
- `apps/agent-host/tests/coding-sessions.test.ts`
- `apps/agent-host/tests/coding-session-catalog.test.ts`
- `apps/agent-host/tests/coding-session-queries.test.ts`
- `apps/agent-host/tests/coding-knowledge.test.ts`
- `apps/agent-host/tests/coding-build-gate.test.ts`
- `apps/agent-host/tests/coding-peripheral-edit.test.ts`
- `apps/agent-host/tests/coding-snapshot-projection.test.ts`
- `apps/agent-host/tests/session-lifecycle.test.ts`
- `apps/desktop/renderer/tests/desktop-actions.test.ts`
- `packages/desktop-protocol` 相关 validation 测试（如有）

### 14.2 检查命令

按改动范围执行：

- `pnpm exec vitest run <相关测试文件>`
- `pnpm lint`
- `pnpm typecheck`
- `pnpm test`
- `pnpm build`
- `pnpm desktop:dsh:build`
- `pnpm verify:vendor`
- `pnpm verify:docs`

桌面 E2E、CDP、真实窗口冒烟不在默认检查内；仅在用户明确要求时运行。

## 15. 实施顺序

开工时先注明基线提交及纳入的工作区改动，确认 Host、Main 和测试共享的 `stateRoot` 接口。与路径迁移工作有重叠时，以选定基线的接口对齐会话索引测试。

### T1：协议与注册表

- 新增 `packages/desktop-protocol` 预设类型和字段。
- 新增 `apps/agent-host/src/agent-presets/` 注册表。
- 增加名册、当前预设和可选状态投影，为会话摘要提供已保存预设和不可用状态。
- 实现 §9.1 的请求和错误结果校验，覆盖 Main、preload 与 Host 的现有入口。
- 先不改变运行行为：默认仍是 MCU。

验收：类型、校验和注册表单测通过；现有测试不变。

### T2：Prompt 拆分

- 保存当前 MCU 输出 golden。
- 抽出通用骨架和 `standard`/`mcu` 片段。
- 更新 `coding-system-prompt.test.ts`。
- 更新 `scripts/evaluate-system-prompt.ts` 的调用，沿用 MCU 基线口径。
- 保证 MCU 输出逐字节不变。

验收：MCU golden 通过；standard 负向断言通过。

### T3：Host 组合

- `open()` 按预设装配 prompt、工具、Skill 和知识，保留共享构建门禁。
- 按目标会话预设装配实时及历史证据投影，保持 MCU 回执链接和标准命令回执。

验收覆盖工具与资源、实际 Skill 读取、双模式门禁、实时与历史证据及 MCU 行为回归。

### T4：会话生命周期与持久化

- 接入 §9.2 的创建、打开指定会话和空白切换语义，Host 默认固定 `mcu`。
- 将预设变更和首轮受理纳入同一提交门。按 §9.3 验证落盘、发布和回滚。
- 将 Host 启动、历史和桌面目录接到 §9.4 的读取状态，验证 fork、重启、旧行和损坏索引。

验收覆盖首次提交、并发、索引写入失败、坏索引不覆盖和修复后重启。

### T5：transport 与 DSH UI

- 按 §11.1 定向恢复 DSH chip 和标签，与原 DSH 注册图一起构建。
- 接入 §11.2 的 transport 请求、恢复错误、提交等待和会话投影。
- 同步 DSH 来源改动记录。覆盖影响移植条目时更新 `vendor-provenance.json` 并运行 `pnpm vendor:render`。若改动登记在 manifest 的来源输入，同步对应本地 hash 并保留许可。

验收覆盖 renderer 约定、DSH 源码构建 `pnpm desktop:dsh:build` 与来源门禁 `pnpm verify:vendor`。

### T6：文档与最终检查

- 更新 `docs/product.md` 的当前可用范围和验收行为，明确选择器时机与 MCU 结果范围。
- 更新 `docs/architecture.md` 中 Host 预设组合的归属。
- 新增 `docs/subsystems/agent-presets.md`，记录已验证的契约、生命周期、组合和失败行为，并同步 `docs/public-manifest.json`。
- 更新 `docs/subsystems/README.md`、`docs/development.md`、`docs/testing.md`、`docs/security.md`。
- 按 §14.2 核对检查结果，复用未受后续变更影响的有效结果。

验收时核对 §18 的各项结果，并记录实际执行的检查和未运行的桌面验收。

## 16. 风险与审核点

| 风险 | 处理 |
|---|---|
| DSH `ui-agent-preset` 入口耦合设置页/Creator | build override 保留 chip/标签和内置设置页；禁用 Creator/plugin 入口；renderer 测试覆盖默认设置与组合读取 |
| Prompt 拆分改变 MCU 行为 | 先做 golden，再重构；MCU 逐字节对比 |
| 标准模式资源范围过宽或过窄 | 用同一 Host 的实际 Skill 调用核对内置、用户与工程资源，独立验证共享门禁 |
| 空白复用或恢复时套用错误预设 | 按目标语义使用索引和实时投影，验证同工程与跨工程缓存及不可重试错误 |
| 首轮与预设切换交错 | 验证 Host 提交门与 DSH 在途选择等待，核对草稿、首轮真实工具和标签 |
| 重建或写盘失败留下半初始化状态 | 按 §9.3 验证回滚与重启 |
| 旧行兼容掩盖坏索引 | 仅按 §9.4 迁移合法旧行，注入无效文件并逐字节比对 |
| 本地化 | `standard` 用 DSH 内置文案；`mcu` 首版中文，后续补字典 |

审核重点是双模式门禁一致、新建与指定目标的语义、首轮提交和切换的互斥，以及索引损坏后的可恢复性。

## 17. 后续（不在本计划）

阶段 1 完成并验收后，再单独设计：

- 知识库模式：知识库设计仓工作区、内置通用 Skill、仓库规则授权、`build/verify/test` 命令策略。
- 模板开发模式：知识读取方式（已安装知识包/只读外部根目录/父工作区），模板仓命令限制，和知识库模式的共享边界。
- 默认模式偏好和设置入口。
- 用户自定义预设或 DSH Creator 等价能力（如需要，必须先做安全设计）。

## 18. 完成定义

- [ ] 新建、打开指定会话、修改空白三类操作符合 §9.2。首次启动和省略预设的新建默认 `mcu`。
- [ ] 首轮提交与空白切换按 §9.3 互斥，失败保留草稿，首轮实际目录与标签一致。
- [ ] `standard` 排除随附 MCU 工具、Skill 和知识注入。两个模式均保留授权资源和烧录前构建门禁。
- [ ] `mcu` 现有 prompt、工具、知识和外设编辑行为通过回归。
- [ ] 两种模式的实时与历史投影一致，MCU 证据与命令回执可查看。
- [ ] 重启、fork、旧行迁移和切换工程隔离通过测试，损坏索引不被覆盖，未知预设可定位并保留。
- [ ] DSH chip、会话头标签和内置预设设置页显示真实预设；无 Creator/自定义入口。
- [ ] 产品、架构、子系统、开发、测试、安全文档同步。
- [ ] §14.2 的相关单测、仓库检查、DSH 源码构建及来源和文档门禁通过。
