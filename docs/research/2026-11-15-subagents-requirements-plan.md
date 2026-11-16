# 子智能体（Subagents）需求与实施计划（评审稿）

> 状态：历史快照（受控范围已评审，P1–P4 已实现，P5 收口中；桌面/真实模型未验收），仅作历史参考，不构成当前需求或工程依据。

**日期**：2026-11-15

**性质**：供产品评审的范围变更提案与实施记录。2026-11-15 用户确认“单主 Agent + 只读子智能体”的受控范围并认可进入 P0；本稿补入委派策略、报告证据和灰度验证三项评审反馈。P0 已完成正式范围迁移、来源/许可核对和基线记录；P1–P4 已实现（delegation core、三个只读角色、Host 接入、协议与 DSH 卡片映射），P5 正在收口。桌面 E2E 和真实模型验收未运行，工程事实按实际实现同步。

**依据**：ThinkRail 本地源码 `D:\WorkSpace\thinkrail`（commit `883affb98416fddd2d8c4f7f18fba92cc435cb4b`，工作树干净）；本仓库当前工作树（`main` 分支，本文只基于当前路径和已读实现，其他并行未提交改动不在范围内）。ThinkRail 的 `packages/pi-delegation` 和 `packages/pi-subagents` 是纯 Pi 扩展，不依赖 `@thinkrail/*` 运行时。

---

## 1. 先决条件

当前仓库明确只交付单 Agent：[AGENTS.md](../../AGENTS.md#常驻规则) 第 1 条、[product.md](../product.md#产品目标) 和 [product.md](../product.md#工程理解与轨迹优化) 都排除了多 Agent。因此“做子智能体”首先是一次**产品范围变更**，不是普通功能补齐。

本提案建议把目标定义为：

> **单主 Agent + 只读子智能体**：主 Coding Agent 可以把一个自包含的调研、规划或审查任务委托给隔离的子会话；子智能体只读工作区，不能写文件、执行命令、调用 MCP、继续委派或改变权限。首版不做多主 Agent、团队编排、worktree 并行修改和后台子代理。

这个范围保留了子智能体最有价值的用途——把大范围搜索、并行调研和独立审查从主上下文里分出去——同时避免提前引入写权限、审批传播和并发编辑冲突。

如果评审要求首版直接支持可写 `worker`，本计划需要增加一节“子会话写/执行权限与审批传播”，工期和安全评审范围都会明显增大。

### 1.1 评审记录（2026-11-15）

用户确认五点方向：三个只读角色、前台运行、参考 ThinkRail 并收在 `runtime-pi`、默认关闭灰度、复用 DSH 卡片。同时要求补清三个使用效果问题，已分别落在 `SUB-13`（委派策略）、`SUB-14`（报告证据）和 `SUB-15`（灰度收益）。用户明确：只读子智能体应排在新增面板、自定义角色和后台运行之前；当前 `docs/testing.md` 的验收证据缺口继续收口，不被子智能体工作覆盖。

---

## 2. ThinkRail 参考实现

ThinkRail 已有完整实现，而且它本身就是 Pi 上的扩展：

| 层 | ThinkRail 位置 | 作用 |
|---|---|---|
| 委派核心 | `packages/pi-delegation` | `createChild` / `runQueued` / `abort` / `steer` / `collectResult`；父子 lineage、每父 FIFO、并发槽、用量和生命周期事件 |
| 子智能体工具 | `packages/pi-subagents` | `Agent` + `get_subagent_result`；内置 `scout` / `planner` / `worker` / `reviewer`；agent definitions、模型/思考等级、前台/后台、递归护栏 |
| UI | `apps/web/src/chat/tools/subagent/AgentCard.tsx`、`apps/web/src/chat/SubagentTranscriptDialog.tsx`、`apps/web/src/chat/resources/` | Agent 卡片、子会话 transcript、Resources 面板 |
| 设置 | `apps/web/src/panels/SubagentSettings.tsx` | 全局/工作区开关、每个会话的并发上限 |
| 验收 | `e2e/subagents.live.spec.ts`、`e2e/chat-resources.live.spec.ts`、`e2e/subagent-settings.spec.ts` | 前台/后台、transcript、取消、并发、设置 |

ThinkRail 的包在依赖上很干净：`pi-delegation` 只依赖 Pi peer dependencies，`pi-subagents` 只依赖 `pi-delegation` 和 Pi/typebox。它比 DSH 的 `ui-subagent` 更适合作为本项目的参考，因为我们的 Host 也是 Pi `AgentSession`，不需要再引入 DSH 的事件溯源会话服务。

但不要直接复制它的 UI：ThinkRail 的 `AgentCard`、`Resources` 和 `SubagentSettings` 依赖 ThinkRail 自己的 React store、contracts 和 UI primitives；我们的默认前端是 DSH 组件树（[architecture.md](../architecture.md#dsh-复用边界)），不能把这些组件原样贴进来。

许可证方面 ThinkRail 是 Apache-2.0；本仓库 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md) 目前把它列为“设计参考、不复制源码”。如果决定实际移植源码，必须新增 provenance 条目、保留版权与许可声明并标注修改，不能沿用“仅设计参考”的表述。

---

## 3. 范围

### 3.1 首版范围（建议）

| 能力 | 首版行为 |
|---|---|
| 委派入口 | 主 Coding Agent 的模型可见 `Agent` 工具，参数 `subagent_type`、`task` |
| 角色 | 内置 `scout`（只读调研）、`planner`（只读规划）、`reviewer`（只读审查） |
| 运行方式 | 前台运行；父轮次等待所有前台子任务结束；每父轮次最多 2 个 `Agent` 调用；父会话并发 1–2，`maxConcurrent=1` 时第 2 个调用排队 |
| 上下文 | 子会话是全新 Pi 会话，不继承父对话、目标、计划、队列或工具调用历史 |
| 工具 | 只能使用工作区只读工具：`read_file`、`list_files`、`find_files`、`search_files` |
| 结果 | 子任务返回有界报告；父会话的 `Agent` 工具结果携带角色、子会话 ID、状态、用量和耗时 |
| 取消 | 父轮次/父会话取消时，所有子任务一起取消；不自动重试 |
| 持久化 | 子会话记录保存在父会话的 agent 目录下；主会话列表不显示子会话 |
| UI | 首版复用 DSH 已有 `subagent` 工具卡显示任务、状态和报告；不新增 Resources 面板 |
| 开关 | `MCU_CODING_SUBAGENTS=0` 默认关闭；打开后才向模型注册 `Agent` 工具 |

### 3.2 首版不做

- 可写 `worker`，以及任何子会话文件修改、移动、删除、命令执行；
- 后台子代理、父轮次结束后继续运行、自动唤醒；
- 子智能体再委派（递归）；
- MCP 工具、网络工具、`ask_user`、计划提交、目标更新；
- 用户自定义 agent definitions、模型选择、推理等级选择；
- 多主 Agent、agent team、workflow、DAG、worktree 并行修改；
- 跨工作区、远程 Host、跨会话共享子智能体；
- 子会话 transcript 的完整历史分页与专用 Resources 面板（作为后续增强）。

---

## 4. 功能需求

### SUB-01 委派入口

- 仅在 `mode === 'coding'` 且 `MCU_CODING_SUBAGENTS=1` 时注册 `Agent` 工具；关闭时模型看不到该工具。
- `Agent` 参数：
  - `subagent_type`：必填，首版只接受 `scout`、`planner`、`reviewer`；
  - `task`：必填，1–16,000 字符，必须自包含，不得要求子智能体读取父会话历史。
- 工具描述列出角色、只读边界、并发上限和“不能调用 MCP/不能继续委派”。
- 不在 `Agent` 参数中接受文件路径、权限模式、模型或任意系统提示词。

**验收**：关闭开关时工具不存在；开启后工具描述与实际白名单一致；非法角色和空任务返回可读错误。

### SUB-02 内置角色

| 角色 | 用途 | 允许工具 | 输出 |
|---|---|---|---|
| `scout` | 快速定位代码、符号、调用点和相关文档 | `read_file`、`list_files`、`find_files`、`search_files` | 压缩后的路径/符号清单与风险点 |
| `planner` | 把目标转成按文件排序的实施步骤 | 同上 | 目标、有序步骤、风险与未知项 |
| `reviewer` | 审查指定 diff/区域的正确性、安全性和回归风险 | 同上 | 按根因去重的发现与明确结论 |

- 角色 system prompt 由本仓库维护，不直接读取 ThinkRail 的角色文案；可以按其结构参考。
- 子会话继承父会话的实际模型和思考等级；首版不支持角色 pin 模型。
- 角色定义不包含 `AI 身份` 之外的敏感信息；不把父会话的 AGENTS/CLAUDE 规则自动注入子会话，任务文本负责携带必要背景。

**验收**：三个角色都能完成一次真实 Pi 子会话；角色间工具白名单一致；未知角色被拒绝。

### SUB-03 上下文隔离

- 子会话是 `SessionManager` 的新会话，不携带父会话的 `messages`、compaction、goal、plan、queue 或 pending questions。
- 子会话 system prompt 只由以下部分组成：
  1. 角色 system prompt；
  2. 子智能体协议（非交互、一次任务、最终报告即全部输出、不得提问）；
  3. 环境块（cwd、平台、可用时 Git 分支）。
- 子会话不自动加载项目 `AGENTS.md`、Skill 目录或项目 context files；父 Agent 必须把必要事实写进 `task`。这避免把父会话的授权上下文误当成子会话授权。
- 子会话的 cwd 固定为父工作区；不接受 `cwd` 参数。

**验收**：子会话历史中不存在父用户消息和父工具结果；子会话请求不包含父 Skill 目录；任务文本中的路径按工作区 cwd 解析。

### SUB-04 只读安全边界

- 子会话的工具注册表只包含 `read_file`、`list_files`、`find_files`、`search_files`；从**工具注册层**移除写、执行、MCP、提问、计划、目标、todo 工具，不能只靠 system prompt 约束。
- 所有路径校验复用 `createCodingTools` 的工作区边界、保护路径、realpath 与符号链接检查；子会话不能读取 `.mcu-desktop`、`.git`、`.env*` 等保护路径。
- 子会话不能提升权限，不能修改父会话的权限文件，不能写 `permission-grants.json`。
- 子会话不加载 MCP 引擎，不能调用任何 `mcp__*` 工具。
- 子会话不能调用 `Agent` 或 `get_subagent_result`，递归由工具白名单和角色注入双重阻断。

**验收**：尝试让子会话写文件、执行命令、调用 MCP、再次委派均失败；失败不产生文件或子进程副作用；父会话权限不变。

### SUB-05 任务总数、并发与轮次

- **每个父轮次最多提交 2 个 `Agent` 调用**；第 3 个调用在运行时直接拒绝，不创建子会话，也不进入队列。
- 每父会话并发上限可配为 1 或 2，默认 2：
  - `maxConcurrent=1`：第 2 个调用排队，前一个结束后启动；
  - `maxConcurrent=2`：两个调用可并行。
- 父轮次等待全部前台子任务结束；不允许后台运行。
- 子任务默认最多 8 个模型轮次；达到上限以 `aborted` 结束，并明确报告“达到轮次上限”。
- 子任务不自动重试；父模型可以决定是否重新委派。
- 关闭 `MCU_CODING_SUBAGENTS` 后，已启动的子任务继续完成；新调用被拒绝。

**验收**：同一轮第 3 个 `Agent` 调用被拒绝且没有新建子会话；`maxConcurrent=1` 时 2 个调用为 running/queued，`maxConcurrent=2` 时两个并运行；轮次上限不会无限循环。

### SUB-06 结果、状态与错误

- `Agent` 工具结果 `details` 至少包含：
  - `childSessionId`；
  - `roleName`；
  - `status`：`queued` / `running` / `completed` / `error` / `aborted`；
  - `task`；
  - `report`（最终文本，最多 50,000 字符）；
  - `usage`：输入、输出、缓存读/写、成本（已知时）、轮次；
  - `durationMs`。
- `completed` 只表示子智能体正常返回报告，不代表父任务或用户任务完成。
- `error` 优先返回具体错误原因，再附可用报告；不得把失败包装为成功。
- `aborted` 明确区分用户取消/父取消/轮次上限。
- 报告超过 50,000 字符时截断并附 `[truncated]` 标记；完整内容留在子会话记录中，父上下文只拿有界报告。
- 子会话运行状态可以通过工具更新的 `details.status` 刷新；不把子会话的 token 流逐块灌入父会话。

**验收**：成功、模型错误、工具错误、父取消、轮次上限五类结果分别有可区分状态；错误不显示为 completed；报告超限可恢复。

### SUB-07 取消与生命周期

- 父 `Agent` 工具调用收到 `AbortSignal` 时，子任务同步进入取消；父轮次停止后子任务不得继续消耗 token。
- 父会话关闭、Host 重启、工作区切换时，所有活跃子会话被处置；不留下后台运行。
- 取消子任务后保留子会话记录和已收到报告，状态为 `aborted`；不自动重投。
- 迟到结果只允许写入原父调用，不得串到新会话或新工作区。

**验收**：停止父轮次后 1 秒内子任务不再有模型请求；切换会话/Host 重启后旧子任务结果不进入新会话。

### SUB-08 持久化与恢复

- 子会话文件放在父会话的 `agentDir` 下的 `delegation/<workspaceId>/<parentSessionId>/`；主会话列表不显示子会话。
- `Agent` 工具结果的 `childSessionId` 是 transcript 的稳定身份；父会话重开后可从工具结果读取该 ID。
- 子会话 transcript 是只读历史；父会话重开后不自动重启子任务，不自动补投报告。
- 如果父会话在子任务运行中崩溃，父历史保留一个“结果未知/中断”的 `Agent` 工具结果；子会话文件若存在，只能显示为已中断历史。
- 删除父会话时删除其子会话目录；删除工作区时删除该工作区下的 delegation 目录。清理失败不阻塞会话删除，但要记录可读诊断。
- transcript 读取应限制在已登记的父/子关系内；拒绝任意路径和跨父会话读取。

**验收**：重开父会话不恢复子任务；transcript 可用；跨父会话读取失败；删除父会话后子目录不存在或报可诊断错误。

### SUB-09 UI 呈现

首版复用 DSH 已有 `subagent` 工具卡，不新增独立面板：

- 折叠行显示角色名（作为任务摘要前缀）、任务首行、运行/完成/失败状态；
- 展开显示任务和最终报告；子会话 ID、角色、用量和耗时可从工具结果 `details` 读取，首版不保证全部出现在 DSH 卡片正文；
- 运行中显示状态；错误自动展开错误原因；
- 不显示子会话的逐 token 流，也不显示未授权工具；
- 历史中的 `Agent` 调用按同一 card 显示；缺少 details 的旧记录退回普通工具卡；
- 子会话 transcript 的完整阅读器和 token/成本明细作为后续阶段，不阻塞首版。

**验收**：父会话中能看到 `scout` 调用、running/completed/error/aborted 状态和最终报告；不出现子会话在父会话列表中的普通会话行；`details` 中的角色/子会话 ID/用量可被后续 UI 或诊断读取。

### SUB-10 可观测性

- 事件存储增加（或复用现有工具事件中的结构化 details）：
  - `subagent.created`：父会话、子会话、角色、任务摘要；
  - `subagent.run-started`：开始时间、模型；
  - `subagent.run-ended`：状态、耗时、用量、停止原因。
- 事件不记录子会话完整 prompt、完整报告或凭据；报告只进子会话记录和父工具结果。
- Host 日志和 UI 诊断只显示 ID、角色、状态，不显示敏感正文。
- `subagent.created` / `run-ended` 必须能在重启后与父工具结果、子 transcript 对上；无法对上时明确标未知。

**验收**：一次成功委派产生可关联的三类事件；删除/重启后旧事件不被伪造为成功。

### SUB-11 配置与灰度

- `MCU_CODING_SUBAGENTS=1` 才启用；默认 `0`（仓库/测试/首次发布均关闭）。
- `MCU_CODING_SUBAGENTS_MAX_CONCURRENT` **只允许 1 或 2**，默认 2；其他值拒绝启动并给出可读错误，不静默回落。
- 每轮最多 2 个 `Agent` 调用是独立于并发上限的硬限制；即使 `maxConcurrent=2`，第 3 个调用也在运行时被拒绝。
- 首版不提供设置 UI；灰度期使用环境变量，稳定后评估是否加入设置页。
- 关闭开关不改变已有历史、不删除 transcript、不影响普通 Coding 会话。

**验收**：默认关闭时模型请求中没有 `Agent` 工具；开启后 1/2 两个并发值生效；0、3、4 等非法值明确拒绝；第 3 个调用被拒绝。

### SUB-12 文档与术语

**P0 只迁移批准的行为、验收和范围措辞，不把能力写成当前可用；实现和验证完成后再更新“当前可用范围”。**

P0 需要同步：

- [AGENTS.md](../../AGENTS.md#常驻规则) 第 1 条：从“只交付单 Agent”改为“单主 Agent，可委派只读子智能体；不提供多主 Agent/团队编排”。这是产品范围措辞，不代表能力已可用。
- [product.md](../product.md#当前可用范围) 的排除项：把“多 Agent”改成“多主 Agent/团队编排”；子智能体的行为与验收放在“待补齐需求”或明确标注“尚不可用”的计划范围，**不要加入当前可用范围表**。
- [product.md](../product.md#当前可用范围) 的当前可用范围表：P0 保持原样，直到实现和验证完成。
- [architecture.md](../architecture.md#dsh-复用边界) / [security.md](../security.md#文件与执行) / [testing.md](../testing.md#测试与检查) / [runtime-pi.md](../subsystems/runtime-pi.md)：随实际实现和验证同步更新，不在 P0 提前写成已实现事实。

**验收**：P0 的 `product.md` 明确区分“计划中的待补需求（尚不可用）”和“当前可用范围”；`pnpm verify:docs` 通过；术语统一为“子智能体 / subagent”，不出现“team / 多主 Agent 已支持”的暗示。

### SUB-13 委派策略

主 Agent 的 system prompt 和 `Agent` 工具描述必须写明“什么时候委派”，避免每个任务都增加启动和汇总成本：

- **直接完成**：单文件/少量文件的修改、单点问答、已知位置的读取、需要用户交互或权限决定的任务。
- **委派 `scout`**：目标路径未知、需要跨多个模块/大量文件搜索、需要分别核查两个独立实现或数据流的任务。
- **委派 `planner`**：改动范围大、需要先形成按文件排序的方案，但主 Agent 还不应直接编辑的任务。
- **委派 `reviewer`**：主 Agent 已有明确的 diff/区域/验收标准，需要独立上下文复核正确性、安全性和回归风险的任务。
- 一个父轮次最多发起 2 个子任务，第 3 个由运行时直接拒绝；任务重叠时合并为一个；子任务不应只是把主 Agent 已有的计划复述一遍。
- 委派任务必须写清：目标、范围、已知路径/符号、需要返回的证据、明确不做什么；变更审查还必须带 diff 或修改前后快照。

**验收**：构造“小单文件修改”“跨模块排查”“独立审查”三类请求，模型引导分别选择直接完成、`scout`、`reviewer`；没有把简单任务默认委派。

### SUB-14 报告证据

子智能体报告必须可核查，不能只给结论：

- 统一报告结构：结论；证据（`path:line` 或可定位的符号/片段）；已确认项；未确认/假设；建议的下一步。
- 不得编造文件、路径、行号、测试结果或“已运行”的命令；没有实际看到的证据必须标“未确认”。
- `scout` / `planner` / `reviewer` 都不能执行 `exec_command`，因此不能运行 `git diff`、测试或构建，也不能读取 `.git`。这三类“已验证”结论必须由父 Agent 通过自己的受控工具取得。
- `reviewer` 必须区分两种审查，并在报告标题中写明：
  - **区域审查**：父 Agent 提供明确的文件范围或受控快照路径；reviewer 只能评价**当前源码**，结论必须注明“基于当前源码，未证明某次改动引入”；
  - **变更审查**：父 Agent 必须提供 diff 文本或修改前后快照；如果只有文件范围而没有 diff/前后快照，reviewer 只能做区域审查，不能得出“这次改动是否正确/是否引入回归”的结论。
- 变更审查缺少 diff/前后快照时，reviewer 必须返回 `missing-change-evidence`，不能凭记忆、当前源码或猜测补出改动内容。
- 父 Agent 把报告转述给用户时，必须保留审查类型、`path:line` 和未确认项；不能把区域审查的“没有发现问题”表述为“变更已验证通过”。

**验收**：区域审查与变更审查在报告标题和结论中可区分；变更审查缺少 diff/前后快照时被拒绝；报告含路径与行号；父 Agent 不会把子智能体的未验证结论当作用户任务的完成证据。

### SUB-15 灰度收益验证

灰度以“复杂任务是否做得更好”为目标，不以“并发看起来更快”作为结论：

- 固定同一批任务、同一工作区版本、同一模型/权限和同一初始会话状态，对比基线（无子智能体）与候选（只读子智能体）。
- 每个任务记录：完成质量（验收 rubric/是否漏证据/是否引入错误）、墙钟耗时、父+子总 token、工具调用数、子任务数量、委派是否合理。
- 至少覆盖三类任务：跨模块调研、独立问题并行调查、已有 diff 的独立审查；每类至少 3 个任务，交错运行，避免只跑有利样本。
- 不承诺并发一定更快或更省；如果质量没有改善、证据完整性下降或总 token 明显增加，保持默认关闭并报告结论。
- 真实模型灰度只在用户明确授权后运行；faux provider 只验证机制，不冒充质量证据。

**验收**：灰度报告同时给出质量、耗时和总 token 三项，不以单一速度指标下结论；无法证明收益时不默认开启。

---

## 5. 非功能约束

| 维度 | 约束 |
|---|---|
| 成本 | 每个父轮次最多 2 个 `Agent` 调用；每父会话并发 1–2；子会话最多 8 轮；报告最多 50,000 字符；父会话只接收摘要，不接收子会话的所有工具输出 |
| 安全 | 只读工具白名单；子会话不能执行、写、MCP、提问、递归、提权；路径保护与父工具共用 |
| 可靠性 | 父取消/关闭/Host 重启必须收敛所有子会话；不自动重投；迟到结果丢弃 |
| 性能 | 子会话使用独立 `AgentSession`，不复制父上下文；不为 UI 增加每 token 跨进程转发 |
| 可维护性 | ThinkRail 代码只保留需要的 delegation 子集；不把 DAG/resource/fork-captured 等未使用模块带进来 |
| 许可 | 如移植 ThinkRail 源码，更新 `THIRD_PARTY_NOTICES.md` 与 `vendor-provenance.json`；保留 Apache-2.0 版权和修改说明 |

---

## 6. 技术方案

### 6.1 代码放置

**建议**：把 ThinkRail 的最小 delegation 核心放进 `packages/runtime-pi/src/subagents/`，而不是新建一个可以 import Pi 的包。

原因：

- [AGENTS.md](../../AGENTS.md#常驻规则) 和 [architecture.md](../architecture.md#dsh-复用边界) 规定只有 `packages/runtime-pi` 可以 import `@earendil-works/pi-*`；
- ThinkRail 的 `pi-delegation` / `pi-subagents` 直接 import Pi SDK，放进应用包会破坏依赖边界；
- 放在 `runtime-pi` 内部可以把“Pi 会话装配”和“子智能体扩展”留在一个可审计边界内。

建议结构：

```text
packages/runtime-pi/src/subagents/
  types.ts          # 子会话/运行/结果类型
  delegation.ts     # 从 ThinkRail 裁剪的 createChild/run/abort/registry/semaphore
  storage.ts        # delegationRoot/<scope>/<parent>/<child>.jsonl 路径与校验
  definitions.ts    # scout/planner/reviewer 内置角色
  agent-tool.ts     # Agent 工具 + 角色解析 + 结果 shaping
  index.ts
```

暂不移植 ThinkRail 的 resource owner、`fork-captured`、`pi-dag`、`reopenChild`、resource transcript、后台 completion 等模块；这些不属于首版。

### 6.2 子会话工具注入

ThinkRail `pi-delegation` 的 `assemble()` 当前只接受工具名 `tools`，没有把宿主自定义工具传给 `createAgentSession` 的 `customTools` 参数。我们的 Coding 工具是 `read_file` / `find_files` / `search_files` / `list_files` 等自定义 `ToolDefinition`，不能依赖 Pi 内置 `read` / `grep`。

因此需要给 delegation core 增加一个受控 seam：

```ts
interface SubagentSessionOptions {
  // ...
  customTools?: readonly ToolDefinition[]
  toolNames?: readonly string[]
  agentDir: string
  delegationRoot: string
}
```

同时把 `@earendil-works/pi-agent-core`、`@earendil-works/pi-ai` 和 `typebox` 加为 `packages/runtime-pi` 的直接依赖；不能依赖 `pi-coding-agent` 的传递依赖。

子会话创建时：

- 用 `createCodingTools({ workspaceRoot, ledger, mode: 'read-only', planMode: false, ... })` 生成工具集；
- 只保留 `read_file`、`list_files`、`find_files`、`search_files` 四个 `ToolDefinition`；
- 把 `customTools` 交给 `createAgentSession`，不要仅靠 `tools` 名称过滤；
- 子会话自己的 `ApprovalLedger` 不注册任何写/执行审批，因为首版没有写/执行工具。

**这是首版最重要的安全实现点**：如果子会话退回 Pi 内置 `read` / `bash`，就会绕过我们的路径保护、沙箱和审批，必须用测试阻止。

### 6.3 父会话集成

在 [session.ts](../../packages/runtime-pi/src/session.ts) 的 `openHostSession` 中：

1. 读取 `spec.subagents` 配置（enabled、maxConcurrent、agentDir、delegationRoot）；
2. 创建 `createDelegationService({ agentDir, delegationRoot, scope: workspaceId, modelRuntime: spec.modelRuntime, customTools: childTools })`；
3. 把 `createSubagentsExtension({ service, isEnabled: () => config.enabled })` 加入 `extensionFactories`；
4. 在 `session_shutdown` / `dispose` 中调用 `service.disposeChildrenOf(parentSessionId)`；
5. 将子会话的 `parentSessionId` / `roleName` / `childSessionId` 写入工具 details。

子会话本身仍是 Pi `AgentSession`，不建立第二套 Agent Loop、会话存储或 Compaction。

### 6.4 协议与 UI 映射

- `CodingToolCallView` 增加可选 `subagent` details（只读 DTO，字段见 SUB-06）。
- [journal.ts](../../packages/desktop-protocol/src/journal.ts) 把 Host 的 `Agent` 工具调用映射成 DSH 已有的 `subagent` 工具名：
  - `journalToolPresentation`：`Agent` → `subagent`，`description` 为 `${roleName}: ${task 首行}`，`prompt` 为完整 `task`，让 DSH 卡片摘要能显示角色；
  - `journalToolResultPresentation`：对 `Agent` 结果**省略 `meta`**，保留报告文本和 `isError`；这样 DSH 的 `subagentDetails` 走历史文本 fallback，显示“agent reply”而不是只显示 activation receipt；
  - 如果后续要显示角色/子会话 ID，再给 DSH `subagent` details model 做本地小补丁，不复制整个 `ui-subagent`。
- 首版不新增 `CodingQuery` transcript API；子会话 transcript 文件留在磁盘，后续阶段再加只读分页。
- DSH 的 `subagent` 卡已在 [ui-tool details-row.tsx](../../vendor/dsh-frontend/source/packages/client/ui-tool/src/client/tool/toolviews/details-row.tsx) 和 `control-details-model.ts` 注册，不需要重新开发一整块 UI。

---

## 7. 实施阶段

| 阶段 | 内容 | 主要产出 | 退出条件 |
|---|---|---|---|
| **P0 范围与来源** | 记录基础 Coding 的修改/测试/停止/恢复现状；继续收口既有证据缺口；完成正式范围迁移（只写计划/待补需求，明确“尚不可用”）；核对 ThinkRail 来源、许可证和 provenance 方案 | 基础闭环基线记录、正式范围迁移（`product.md` 待补需求/`AGENTS.md` 范围措辞）、来源与许可核对记录、代码放置决策 | 当前可用范围表仍不宣称子智能体；基础闭环缺口有明确归属；子智能体首版保持默认关闭；来源/许可证路径明确 |
| **P1 委派核心** | 从 ThinkRail 裁剪 `pi-delegation`：createChild、runQueued、abort、registry、semaphore、storage、父生命周期 | `packages/runtime-pi/src/subagents/{types,delegation,storage}.ts`；单元测试 | 子会话可创建、运行、取消、父子 lineage 正确；无父会话语义回归 |
| **P2 角色与 Agent 工具** | 裁剪 `pi-subagents`：`Agent` 工具、三个内置角色、委派策略提示、报告结构、递归护栏 | `definitions.ts`、`agent-tool.ts`；角色/白名单/报告证据测试 | 三个角色可运行；非法角色、超限任务、递归被拒绝；报告含证据或明确未确认 |
| **P3 Host 集成** | `openHostSession` 注入 service/extension；`customTools` 只读工具 seam；配置/生命周期 | `session.ts`、`coding-service.ts`、`runtime-pi` 导出类型；集成测试 | 真实 Pi + faux model 可完成一次父→子→报告闭环；父取消收敛 |
| **P4 协议与卡片** | `CodingToolCallView.subagent`；journal 映射 `Agent`→`subagent`；状态/报告/错误显示 | `desktop-protocol/coding.ts`、`journal.ts`；投影测试 | DSH 会话中出现可读 Agent 卡；成功/失败/取消状态可见；reviewer 能区分区域审查/变更审查并显示 `missing-change-evidence` |
| **P5 加固与交付** | 并发、轮次上限、持久化、重启/迟到、路径保护、成本边界、灰度指标、文档和全量检查 | 测试套件、灰度报告模板、docs、配置说明 | 所有必跑检查通过；灰度质量/耗时/总 token 三项有记录；无桌面 E2E 声明（除非用户明确要求） |

**工作量估算**：约 3–4 周（单人，按现有代码熟悉度估计；不含评审等待和真实模型验收）。如果首版加入可写 `worker` 或后台运行，估算至少翻倍，并需要单独的权限/审批设计。

### 7.0 P0 准备清单

P0 只做范围、基线、来源和许可证，不写运行时代码：

1. **基础闭环基线**：运行并记录当前 `pnpm test`、`pnpm typecheck`、`pnpm lint`、`pnpm build` 及与修改/测试/停止/恢复相关的定向测试；把 [testing.md](../testing.md#当前证据缺口) 中仍存在的缺口逐项保留，不用子智能体计划掩盖。
2. **来源与许可证**：核对 ThinkRail `883affb...` 的 `pi-delegation` / `pi-subagents` 文件范围、Pi 1.5.2 与本仓库 1.5.0 的 API 差异；确定是“设计参考”还是实际移植；若移植，更新 `THIRD_PARTY_NOTICES.md` / `vendor-provenance.json`，保留 Apache-2.0 版权和修改说明。
3. **正式范围迁移**：在 `docs/product.md` 的待补需求/计划范围中加入子智能体行为与验收，并明确标注“尚不可用”；`AGENTS.md` 只改范围措辞；`product.md` 的“当前可用范围”表保持原样。工程文档（architecture/security/testing/subsystems）在实现时随实际代码同步，不在 P0 写“已实现”。
4. **门槛记录**：P0 只产出文档、基线记录和来源核对结果；未完成 P0 不进入 P1。

### 7.0.1 P0 执行记录（2026-11-15）

- **正式范围迁移**：已写入 [product.md](../product.md#子智能体受控首版) 的“子智能体（受控首版，尚不可用）”，`AGENTS.md` 规则 1 改为“单主 Agent + 只读子智能体”；`product.md` 的“当前可用范围”表未改，工程文档未提前声明实现。
- **ThinkRail 来源/许可核对**：本地 `D:\WorkSpace\thinkrail` 为 commit `883affb98416fddd2d8c4f7f18fba92cc435cb4b`，工作树干净；`packages/pi-delegation` / `packages/pi-subagents` 不 import `@thinkrail/*`，许可证为 Apache-2.0；但 `pi-delegation` 的 `assemble()` 没有 `customTools` seam，且 `getAgentDir()` 与本仓库显式 `agentDir` 不一致，已列入 P1 改造。`THIRD_PARTY_NOTICES.md` 仍只写“设计参考”，实际移植前必须改成带版权/修改声明的条目。
- **基础闭环基线**：`pnpm typecheck`、`pnpm lint`、`pnpm build`、`pnpm verify:docs` 通过。`pnpm test` 两次全量运行中一次通过（161 files / 1414 passed / 1 skipped），另一次出现 `coding-revert-safety.test.ts` 的“新仓库首次 commit”失败；该用例隔离复跑通过，第二次全量通过，暂按全量负载下的偶发失败记录，不宣称基础闭环完全稳定。子智能体继续默认关闭；现有 [testing.md](../testing.md#当前证据缺口) 的缺口继续保留。
- **后续状态**：P1–P4 已实现；基础闭环的偶发失败仍记录在案，P5 继续观察，不能被子智能体工作掩盖。

### 7.1 P1 详细拆分

1. 只保留 session-parent、`hidden`、非交互子会话；删除 resource/DAG/fork-captured 入口；
2. 保留 `Semaphore`、`RunOutcome`、`DelegationRunDetails`、`childrenOf`、`disposeChildrenOf`；
3. 把 `getAgentDir()` 改为显式 `agentDir`，`delegationRoot` 由 Host 传入；
4. 给 `assemble()` 增加 `customTools` 注入，并补充 `pi-agent-core` / `pi-ai` / `typebox` 直接依赖；
5. 删除未用的 provider extension 复刻逻辑，或保留最小 provider 同步；
6. 为每个安全关键失败路径写测试：未知父、重复运行、已取消、已 dispose、并发超限。

### 7.2 P2 详细拆分

1. 三个内置角色从本仓库定义，不直接复制 ThinkRail 的 `worker` 文案；
2. `Agent` 工具只接受三个角色；
3. 子会话 system prompt 加上“非交互、最终报告即全部输出、不能提问”；
4. 主 Agent system prompt 和 `Agent` 工具描述写入 `SUB-13` 的委派判据；
5. `Agent` 结果 `details` 由 `SubagentRunResult` 生成，不使用 `get_subagent_result`；
6. 三个角色的报告模板统一包含 `SUB-14` 的结论、证据、未确认项；
7. 首版不实现 background 和 completion message。

### 7.3 P3 详细拆分

1. `HostSessionSpec` 增加 `subagents?: { enabled: boolean; maxConcurrent: 1 | 2 }`；
2. `openHostSession` 每次父会话创建独立 `DelegationService`；
3. `extensionFactories` 加 `createSubagentsExtension`；
4. 子会话工具工厂用父 `workspaceRoot` 和只读 `createCodingTools`；
5. 父会话 `dispose` / `session_shutdown` 处置子会话；
6. `CodingService` 把 `Agent` 工具 details 写入 `CodingToolCallView.subagent`；
7. 添加 `MCU_CODING_SUBAGENTS` 与 `MCU_CODING_SUBAGENTS_MAX_CONCURRENT` 解析，并在 `Agent` 工具入口累计每轮调用数，超过 2 个直接拒绝。

### 7.4 P4 详细拆分

1. 在 `CodingToolCallView` 加可选 `subagent` DTO，校验字段边界；
2. `journalToolPresentation` 将 `Agent` 映射为 DSH 能看到 `subagent` 工具的调用；
3. `journalToolResultPresentation` 保留报告文本与失败状态；
4. 不修改 DSH `ui-subagent` 整个包；如最终报告被 `subagentDetails` 的 activation receipt 分支吞掉，只对 `control-details-model.ts` 做最小本地补丁并更新 manifest；
5. 添加投影测试：`Agent` 工具调用在 Chat 和 Trajectory 中都能识别；报告文本完整；错误状态不丢失。

### 7.5 后续阶段（不在首版实施）

- **可写 `worker`**：在子会话中启用 `write_file` / `edit_file` / `move_file` / `delete_file` 和受控 `exec_command`；必须先设计子会话审批、父/子权限继承、同一文件并发冲突和撤回归属，不能直接打开写工具。
- **后台子代理**：增加 detached run、父空闲唤醒、完成消息、Host 重启后的 result 恢复/未知状态，以及 Resources 的 active/finished 列表。
- **完整设置与 transcript**：增加设置页（开关、并发上限、角色开关）、`subagent.getTranscript` 只读分页、Resources inspector 和停止全部；这些需要新的 UI 模块与协议查询，工作量另计。
- **自定义角色**：支持用户/项目 `.pi/agents` 定义、模型 pin、工具白名单覆盖和项目信任；必须沿用现有项目资源准入，不允许未审阅的项目 agent definition 自动执行。

---

## 8. 测试与验收

### 8.1 必跑单元/集成

| 测试文件（建议） | 覆盖 |
|---|---|
| `packages/runtime-pi/tests/subagents-delegation.test.ts` | 创建/运行/取消/并发/父子 lineage/轮次上限/清理 |
| `packages/runtime-pi/tests/subagents-definitions.test.ts` | 角色解析、未知角色、任务长度、递归护栏 |
| `packages/runtime-pi/tests/subagents-policy.test.ts` | 委派判据提示、任务必填字段、报告结构与未确认项 |
| `packages/runtime-pi/tests/subagents-tools.test.ts` | 子会话仅注册四个只读工具；写/执行/MCP 不可见 |
| `apps/agent-host/tests/coding-subagents.test.ts` | 真实 Pi + faux provider 的父→子闭环、父取消、错误结果 |
| `apps/agent-host/tests/coding-subagent-security.test.ts` | 路径越界、保护路径、符号链接、父权限不变 |
| `apps/agent-host/tests/coding-subagent-review.test.ts` | reviewer 没有 git/exec；区域审查只评当前源码；变更审查缺 diff/前后快照时返回 `missing-change-evidence`；父提供 diff 后可审查 |
| `packages/desktop-protocol/tests/coding.test.ts` | `subagent` details DTO 的边界/不合法输入 |
| `apps/desktop/renderer/tests/desktop-projection.test.ts` | `Agent` → DSH `subagent` 卡映射与报告保留 |
| `apps/agent-host/tests/coding-snapshot-projection.test.ts` | 实时 journal 与历史分页对子会话结果一致 |

### 8.2 负向控制

必须失败的行为：

- 子会话获得 `write_file` / `edit_file` / `exec_command` / MCP 工具；
- 子会话通过 `..`、绝对路径、符号链接读取工作区外或保护路径；
- 子会话调用 `Agent` 再委派；
- 父取消后子会话仍发模型请求；
- 子会话把 `error` / `aborted` 显示为 `completed`；
- 跨父会话读取子 transcript；
- 父会话重开后自动重跑子任务；
- 关闭 `MCU_CODING_SUBAGENTS` 后仍注册 `Agent`。

### 8.3 检查命令

实现阶段至少运行：

```text
pnpm test
pnpm typecheck
pnpm lint
pnpm build
pnpm verify:boundaries
pnpm verify:vendor
pnpm verify:docs
```

涉及 DSH 前端构建时增加 `pnpm desktop:dsh:build`。桌面 E2E / CDP / 真实窗口冒烟仍按 [testing.md](../testing.md#测试与检查) 只在用户明确要求时运行；本计划不把它们自动放进常规验收。

### 8.4 真实模型与灰度验收

- 默认先用 faux provider 验证真实 Pi 会话、工具、取消和持久化；不联网。
- 真实模型验收需要用户明确授权，至少覆盖：两个 `scout` 并行调研、一个 `reviewer` 审查父提供的 diff、一次父取消、一次子任务错误。
- 灰度按 `SUB-15` 运行：同一批复杂任务、同模型/权限/初始状态，交错比较基线与候选；记录质量、墙钟耗时、父+子总 token、工具调用数量和委派合理性。
- 真实模型结果不能替代 COD-18 双技术栈验收；子智能体首版不宣称提升模型质量，只宣称能力可用和安全边界成立。没有灰度证据时不得声称“更快”或“更省”。

---

## 9. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| 子会话使用 Pi 内置工具绕过审批/沙箱 | 严重安全漏洞 | P1 必须加 `customTools` seam；P2 只注册四个只读 `ToolDefinition`；负向测试必须先失败 |
| ThinkRail 核心过大，移植带入未使用逻辑 | 审计面/维护成本 | 只保留 session-parent/hidden/foreground；删除 resource/DAG/fork-captured；按文件列 provenance |
| `getAgentDir()` 与我们的 `agentDir` 不一致 | 子会话写到错误目录或读到错误配置 | `DelegationBindings` 显式接收 `agentDir`/`delegationRoot`；禁止从环境猜 |
| 子会话 transcript 路径穿越/符号链接 | 越界读取/写入 | 复用 storage 的 segment 校验和 `O_NOFOLLOW`；只允许父/子关系 |
| 父轮次取消不彻底 | 继续消耗 token | 子会话 `abort` 同步安装 signal；`disposeChildrenOf` 在父 shutdown 调用；集成测试断言 1 秒内停止 |
| 并发修改工作区 | 首版已排除写；只读不会冲突 | 首版工具白名单禁止写；worker 需另立计划 |
| DSH card 期望 `meta.kind='activation'`，报告显示不完整 | UI 丢失最终报告 | 首版不伪造 activation；若必要只补 `control-details-model` 的报告分支 |
| 许可证更新遗漏 | 合规风险 | 实施 P0 先更新 `THIRD_PARTY_NOTICES.md` / `vendor-provenance.json`；`pnpm verify:vendor` 门禁 |
| 产品范围措辞仍写“单 Agent” | 文档与实现矛盾 | 批准后先改 `AGENTS.md` / `product.md`，再写代码 |

---

## 10. 评审结论与实施门槛

2026-11-15 已确认五项方向：

1. **范围**：首版只做只读 `scout` / `planner` / `reviewer`，可写 `worker` 放到下一阶段。
2. **运行方式**：首版只做前台，不做后台子代理。
3. **来源**：以 ThinkRail `pi-delegation` / `pi-subagents` 为参考，在 `runtime-pi` 内裁剪移植，不从 DSH `ui-subagent` 开始。
4. **默认开关**：首版 `MCU_CODING_SUBAGENTS=0` 灰度，验证后再评估默认开启。
5. **UI**：首版复用 DSH 的 `subagent` 工具卡，暂不新增 Resources 面板和完整 transcript 阅读器。

补充三项已纳入：`SUB-13` 委派策略、`SUB-14` 报告证据、`SUB-15` 灰度收益。

进入编码前还需满足两个门槛：

- 当前基础 Coding 的修改、测试、停止和恢复回归结果有记录；子智能体不得用来替代或掩盖 [testing.md](../testing.md#当前证据缺口) 中已有的验收缺口。
- ThinkRail 的具体移植范围、许可证和 provenance 更新方案经实施前核对；本稿的源码范围不等于已批准逐文件复制。

---

## 11. 完成定义

首版完成必须同时满足：

- 三个只读角色可用，父会话可看到任务、状态、报告和 childSessionId；
- `SUB-13` 的委派判据进入主 Agent 提示；简单任务不被默认委派；
- `SUB-14` 的报告含结论、`path:line` 证据和未确认项；reviewer 不会在没有 diff/快照时猜测审查；
- 子会话工具白名单、路径边界、无 MCP、无递归、无提权由负向测试证明；
- 并发上限、轮次上限、父取消、Host 重启/会话关闭均收敛；
- 持久化路径、重开行为、跨父会话读取拒绝符合 SUB-08；
- `SUB-15` 的灰度报告包含质量、耗时、父+子总 token 和委派合理性；没有收益证据时不默认开启；
- `pnpm test`、`pnpm typecheck`、`pnpm lint`、`pnpm build`、`pnpm verify:boundaries`、`pnpm verify:vendor`、`pnpm verify:docs` 通过；
- [product.md](../product.md) / [AGENTS.md](../../AGENTS.md) / [architecture.md](../architecture.md) / [security.md](../security.md) / [testing.md](../testing.md) / [runtime-pi.md](../subsystems/runtime-pi.md) 已按批准范围更新；
- 未运行桌面 E2E/真实模型验收时明确说明，不把单元测试当作桌面或真实模型验收。
