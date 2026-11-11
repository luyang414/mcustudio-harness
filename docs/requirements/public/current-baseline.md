# 通用 Agent 桌面端 —— 需求与架构 v0.7

> 2026-11-11 已批准的桌面技术选型与功能范围以[桌面对齐修订](desktop-alignment.md)为准；下文保留 v0.7 原裁决作为历史依据。

> 日期：2026-11-10 ｜ 状态：**已批准（§7 六项已裁决；#2 已给暂用名 `McuStudio Harness`，最终名待定）/ v0.7 收敛修订；C1–C6 已闭合，M0 前置裁决条件已满足**
> 方法论：`内部资料，见私有归档`（L0–L8 + 三条铁律）+ 各章精读
> **本地源码基线（Pi）**：`[本地私有 Pi checkout]` @ `2a32a605`（2026-11-05），工作区干净；技术事实以本地源码为准，索引见 §4.13
> **本地源码基线（DSH，参考实现库）**：`[本地私有 DSH checkout]` @ `fcc0ad462`（0.2.2-rc.1，**工作区干净**：2026-11-10 复核 `git status --porcelain` 0 条、HEAD 未变、无 stash / 无 diff），MIT；**移植基线仅取该主工作区**，只借鉴 / 移植、**不引入其运行时**，索引见 §4.14
> **移植来源台账**：`vendor-provenance.md`（记录源 commit、是否含工作区修改、源文件→目标文件、修改摘要、许可、维护责任人；从第一次移植起强制登记）
> Runtime：第一版 **Pi SDK**，RuntimeAdapter 隔离
> 落地顺序：**先通用 Agent 骨架 → 再 MCU 领域包**；施工按 §5 分四批，**L0 契约层不可后移**
> 变更记录：v0.1（260）→ v0.2（350）→ v0.3（570）→ v0.4（703）→ v0.5（781）→ v0.6（807，吸收 v0.5 评审 + 桌面端样式复用）→ v0.7（本稿，按《评审记录-v0.5-v0.6》C1–C6 收敛修订，**不新增模块**）
> **效力声明**：ADR-001 已于 **2026-11-10 获用户批准**（§7-1）；§7 中 `blocking: M0` 的 #1/#3/#5/#6 已全部裁决，#4/#7 已裁定方向，#2 已给开发期暂用名 `McuStudio Harness`、最终品牌名待定（阶段一，**不阻塞 M0**），实现可启动；**M0 PoC 仍须满足本稿 C1–C6 全部闭合、§5 十项门禁与 M0-A1/A2/A3/B/C 小门禁**（v0.6 的 "C1/C2" 指 §4.7 / §4.10 机制修订，已入稿，本稿不再使用该标签）。

---

## 变更摘要（v0.6 → v0.7，收敛修订，**不新增模块**）

> 依据《评审记录-v0.5-v0.6.md》§6 的 C1–C6；全部为**事实 / 一致性 / 契约收窄**修订，不新增模块、不新增里程碑、不扩张 S1 范围。v0.1–v0.6 原封保留，其过期表述以本稿与 `vendor-provenance.md` 为准。

| 条件 | 落点 | 修订内容 |
|---|---|---|
| **C1** | §4.2a / §4.7 / §4.12 | `successContract` 只约束 **task-mode** Profile；chat 用轻量 `ChatCompletionPolicy`（配置字段，非新模块）；§4.7 补 chat 只读工具白名单、禁 `apply_*` / `exec_command`；§4.12 的 `successContracts` 限定 task-mode profiles |
| **C2** | 稿头 / §4.14 / §9.1 / M0-A1 / §8 / 台账 | DSH 基线改为「主工作区干净 + 复核时间戳 + 命令口径」；`worktreeDiff = none`；`productName` 薄入口由本项目自行实现，不依赖任何本地未提交 diff；新增 R21 登记基线风险 |
| **C3** | `vendor-provenance.md` DSH-005 | 补全 11 个文件，标注 `ffi.ts` / `win32-abi.ts` / `path-boundary.ts` 为移植核心，`acl-skill.ts` 为诊断 Skill |
| **C4** | §4.9 / M0-7 | 新增 `context.compacted` 事件，只记 `firstKeptEntryId` / `summaryRef` / `summaryHash` 引用（**不存摘要全文**，遵守 §4.8 真源规则）；Trace Replay 验收加「压缩后模型可见上下文边界可重建」 |
| **C5** | §4.1a / §4.9 / §4.10.1 / §4.10.2 / §4.2a / M0 引言 | P2 七条：事件表与 enum 统一为 13 类、`agent_before_settle` 仅 task、`propose_*` 钩子直通、`preconditionHash` 输入定义、职责表畸形行修正为 13 项、`Pass@1`→`Pass^1`、「只测 5 类」→「10 项判据覆盖 5 类能力」 |
| **C6** | §5 S1 表 / M0-B | 打包（M0-A1/A2/A3）与样式（M0-C）从 **S1 范围列**移出到并行工程轨道，不进 S1 退出判据；M0-B 绕过测试口径由「6 类」校正为 **8 类、至少 6 类有结果** |
| **标签整理** | 稿头 / §5 / §10 / 尾注 | 删除旧稿 `C1/C2`（原指 §4.7 / §4.10 机制修订）标签，改为显式章节引用，避免与本次 C1–C6 撞名 |

**复核依据（2026-11-10，只读实测）**：`git -C [本地私有 DSH checkout] status --porcelain` = 0 条；HEAD `fcc0ad462`，reflog 仅 1 条 2026-11-06 clone 记录、无 stash、无 diff；`packages/sandbox/sandbox-windows-acl/src/` 实有 **11** 个文件；`@deepseek-ai/cordis` 命中 **383 / 410** 个 `package.json`（口径 `rg -l '@deepseek-ai/cordis' -g package.json | wc -l`；旧稿「370 个包」口径不明，作废）。**移植基线仅取主工作区 `[本地私有 DSH checkout]`**。

> 本表只记录修订动作；是否闭合由评审确认，不作自评结论。
>
> **追加（2026-11-10，用户裁决）**：§7 用户指令「待用户裁决……都按照建议做」已落地于 §7 与全稿交叉引用；本轮**只改裁决状态，不改任何架构条款、不新增模块**；#2 因原「建议」为「由用户定」且外部评审列标注「非裁决」，未代答。
> **追加（2026-11-10，品牌暂用名）**：用户指定开发期暂用名 `McuStudio Harness` 并明示「后续再定」。已登记于 §0.1 / §7-2 / §9.1 / §10-8 / M0-A1，新增 R22 登记消歧与商标风险；**不作为最终品牌裁决**。

---

## 0. ADR-001（**已批准 2026-11-10**）：从 DSH 宿主改为 Pi + 自研壳

> 状态：**已批准**（用户 2026-11-10 裁决，§7-1）。自批准之日起，评审稿 v0.3 的**路线章节作废**、资产约束章节保留（见下方「旧稿处置」）；回退条件见下，不得静默切换。

**背景**：此前《需求与架构-通用MCU开发Agent-评审稿 v0.3》已拍板 DSH 做宿主、先 B 后 A'、独立 `DSH_HOME`、facts 证据链 + fail-closed。《Agent运行时选型调研》结论为"DSH 最优，Pi 仅适合场景 C"。

**已批准的决策**：改为 **Pi SDK + 自研 Electron/Vue 壳**，通用 Agent Desktop 独立成产品，MCU 作为 Domain Pack。

**理由**：
1. **主因是产品定位变更**：从垂直 MCU 工具改为通用 Agent 桌面平台。DSH 本身通用，不选它是因为要**完全自有 UI/UX、产品边界与领域能力定义方式**。
2. **控制力更强，不宣称成本更低**：打包/签名/更新以 DSH 官方链路为基线裁剪（§9.1）；**桌面端样式直接复用 DSH 的 CSS 资产**（§4.15，用户建议），进一步省设计成本。两条路线成本在 M0 后做对比。
3. **内核相对精简（口径声明）**：调研稿引 2026-08 论文记录 Pi 循环约 796 行 †，对应当时版本；本地基线 `2a32a605` 已含 `ModelRuntime` / `DefaultResourceLoader` / `AgentSessionRuntime` 等（§4.13）。只作相对判断，M0 核实。

**代价（必须承接）**：
- 独立 Node 运行时来源自己解决（§4.11）；品牌合规、Pi MIT 声明、`THIRD_PARTY_NOTICES.md`（§9.1）；
- **放弃 DSH 现成桌面壳、插件市场与事件溯源会话记录**。其中：
  - **沙箱事实修正**：DSH `packages/sandbox/sandbox-local/src/index.ts` 的平台链含 `win32: ['windows-acl']`，且 "Missing or unusable confinement **fails closed**"。Windows 可移植其**原生受限执行**（§4.10.4），但自报 `enforcement: 'partial'`，须如实标注；
  - DSH 会话日志是**会话事实日志**（Cordis 投影，供 `deriveMessages` 重建上下文），无 `runId`/`attemptId`/`proposalId` 中立审计维度、**无事件级哈希链**，故 §4.9 EventStore 仍须自研；
  - Pi `docs/security.md` 明确无内置沙箱、工具以启动账户权限运行，`containerization.md` 只给外部隔离方案；
- 调研稿指出的"外部可验证性/防篡改"空白需自研（§9.3，第一版只做轨迹回放）。

**旧稿处置（§7-1 批准后已生效）**：评审稿 v0.3 **路线章节作废、资产约束章节保留**（facts 证据链 / 13 系列 facts / 19 MCP 工具 / Keil 编译与静态校验 / WPS 闸口 / 缺 SDK 降级 → §4.12 与 §8；MIT/商标合规 → §9.1；仿真断言 → §8）；选型调研保留；芯片知识库契约草稿保留但标注"草案"。

**回退条件**：§5 的 M0 十项硬判据任一不过，由用户裁决回退；回退 DSH 需恢复评审稿路线章节与 B/A' 链路，回退 `pi-agent-core` 等于自研 harness（须重新评估排期），**不得静默切换**。届时 ADR 标记"已回退"，v0.2–v0.7 归档。

### 0.1 术语表

| 术语 | 含义 |
|---|---|
| **Agent Desktop** | 本产品（通用 Agent 工作平台）的架构称谓，非对外品牌名；对外暂用名见 `McuStudio Harness` 条 |
| **McuStudio Harness**（**暂用名 / provisional**） | 用户 2026-11-10 指定的**开发期暂用品牌名**，用于 `productName`、窗口标题、安装器文案占位；**最终品牌名待用户后续裁决**（§7-2 未定稿，阶段一，不阻塞 M0）。消歧：① 与现有外部专业软件 `mcustudio_desktop`（见下条「MCU Studio / 现有 mcustudio」）无关联；② 其中 "Harness" 是本表的技术术语，也是 DSH（DeepSeek Harness）名称组成部分，**不得据此暗示与 DSH 的衍生或官方关系**（§9.1）；③ 正式发布前须完成商标检索与全量替换，风险见 R22。外部评审「另取品牌」标注「非裁决」，未采纳 |
| **MCU Studio / 现有 mcustudio** | 现有外部专业软件（`mcustudio_desktop`），非本产品；通过 MCP / Bridge 协作。**与暂用名 `McuStudio Harness` 无隶属关系**，命名近似须在 UI / 文案中显式消歧（R22） |
| **Domain Pack** | 领域能力包（Profile / Tools / Skills / 验证器 / 回归集 / 知识库连接器 / 权限策略） |
| **Run / Task** | 一次执行（含 `attempt` 序列）/ 跨 Session 的工作目标聚合 |
| **Harness** | 围绕模型的执行基础设施（Agent Host 核心）；**纯技术术语，与暂用品牌名 `McuStudio Harness` 中的 "Harness" 无关，也不指 DSH**（§0.1 消歧 / R22） |
| **Verifier** | 模型之外的判定者，唯一有"批准完成"权力的组件 |
| **AgentRevision** | Agent Profile 某时刻的**不可变配置快照** |
| **Proposal** | 一次副作用操作的**不可变提案记录** |
| **Trace Replay** | 不调用模型、不执行工具，按已记录**语义事件**重建时间线（第一版目标） |
| **Execution Replay** | 重新执行模型请求与工具调用（第一版**不做**） |
| **受限执行模式** | Windows 主方案为 DSH 式 ACL 原生受限执行（`partial`，非安全沙盒）；不可用时降级为只读 + 白名单 + 高风险默认拒绝 |
| **参考实现库** | DSH 源码定位：只借鉴设计 / 移植独立实现 / 复用样式与构建资产，**不作为依赖或运行时引入** |
| **语义事件** | Host 自定义的中立事件类型（§4.9），与 Runtime 无关，换 Runtime 不改 EventStore |

### 0.2 与 DSH 代码库的关系

用户提出"先按 DSH 已有的实现，再做自研部分"。本稿**采纳为施工顺序，拒绝作为技术路线**：

- **采纳**：DSH 已成熟、错误成本高的基础设施（打包链路、JSONL 持久化健壮性、工具取消与 spill、审批 waterfall、Electron 生命周期、Windows ACL 序列、**桌面端样式资产**）优先照其实现做，再补自研差异化（§5）。
- **例外（不可后移）**：L0 的 `SuccessContract` / `Verifier` / 完成判定状态机必须**第一批**。DSH `goal/README.zh.md:159`「没有独立评估器」、`tool-ralph/README.md:161`「完成由 worker 自报」——与铁律 3 **语义相反**，先跑通再补 Verifier 等于重做数据模型与状态机。
- **拒绝（技术路线）**：不先用 DSH 宿主/profile 做产品再迁移。会形成双运行时与两套会话/完成语义；DSH 0.2.2-rc.1 开发者预览、明确有破坏性变更，**实测 383/410 个 `package.json` 引用 `@deepseek-ai/cordis`**（2026-11-10，口径 `rg -l '@deepseek-ai/cordis' -g package.json | wc -l`；旧稿「370 个包」口径不明，作废），先绑后拆更贵。
- **唯一允许的例外**：用 DSH profile 跑一个 **MCU 领域最小闭环**（验证 facts → MCP → Keil 链路），属领域能力验证，非平台基座。
- **v0.6 新增（用户建议）**：**桌面端样式直接复用 DSH**，但边界严格限定为 §4.15 的"样式层复用、组件层自研"，不构成引入 DSH 客户端运行时。

---

## 1. 三条贯穿铁律

1. **顺序不能倒** → L0 的 Verifier / SuccessContract 必须**最先落地**（§4.2a），**即使先按 DSH 成熟实现搭骨架也不得后移**（§5）。没有 L0，L4 循环只会更快把劣质产出标成"完成"。
2. **先外后内** → 第一版单 Agent，L5–L8 不做；不自研 Agent Loop / Compaction / ResourceLoader；成熟基础设施与样式资产优先借鉴 DSH（§4.14 / §4.15）。
3. **模型不能批准自己的完成** → 完成判定走 §4.7；只有 Verifier 能把 Run 置 `done`，人工门禁只能在其通过后确认；**人工不得把 `failed` 翻成 `done`**，豁免走 §4.10 显式审批与审计。

---

## 2. 产品形态

### 2.1 核心概念与实体关系
- **Agent Profile 全局唯一且可编辑**；**AgentRevision 不可变快照**，Session 创建时固定一个 Revision；
- **Session 关联 (AgentRevision, Workspace)**，Workspace 记环境证据（Git commit / 文件树摘要）；
- **Run 唯一属于一个 Session**，同一 Session 第一版只允许一个活跃 Run，内含 `attempt` 序列；
- **Task 是跨 Session 的聚合**（`TaskItem ↔ Run`）；Session 双 id 映射见 §4.8。

```
AgentProfile (editable) ──< AgentRevision (immutable) ──┐
                                                        ├─< Session (revisionRef, workspaceRef)
Workspace (gitCommit / treeHash) ────────────────────────┘        └─< Run ──< Attempt
Task ──< TaskItem ──ref──> Run ──< Artifact
```

**AgentRevision 至少记录**：`modelProvider/modelId/modelParams`、`systemPrompt` 内容与摘要、Tool 集合及 schema 版本、Skill 版本与内容 hash、MCP 配置版本、`permissionPolicy` 版本、Runtime 版本、`createdAt`。第一版只存**配置快照 + Hash**（§5.1 简化）。

**存储**：结构化元数据与 Proposal 在 SQLite；Pi 会话历史在 `SessionManager`；轨迹语义事件在 append-only JSONL（§4.5 / §4.8 / §4.9）。

### 2.2 与现有 MCU 软件的关系
本产品独立，不塞进 `mcustudio_desktop`；联动三种方式（MCP 专业工具 / 项目上下文 / Diff 回传与跳转）；MCU 作为 Domain Pack 挂上（§4.12）。

---

## 3. 需求：按 L0–L8 分层

### L0 契约层（第一版必做，最先，**不可后移**）
| 需求 | 验收判据 |
|---|---|
| `SuccessContract`：**单次 Run 的确定性验收**（断言 id 集合、一票否决项、`maxTokens`/`maxElapsedMs`/`maxCost` 门槛） | 第三方不看模型解释可复判 成功 / 失败 / **部分成功** |
| **统计指标归 `RegressionSet`**：`Pass@k = 1-(1-p)^k`（k 次独立采样至少一次成功）、`Pass^k = p^k`（连续 k 次独立任务全成功）、`Pass^1 = p`；`k` 必须注明独立采样还是连续任务 | 回归报告能复算；`p=0.6,k=5` 时 `Pass@5≈99.0%` 与 `Pass^5≈7.8%` 不混用 †；**`Best@k` 暂移除**，定义清楚后再加 |
| **单次 Run 用 `maxElapsedMs`；p95 / TTFT / 累计 token 由 RegressionSet / 基准报告给出** | 契约 schema 不出现 p95 字段 |
| `Verifier`：至少一个确定性验证器（代码断言/编译/状态差异），输出证据与修复条件 | 假成功样例被判失败；同一轨迹重复判定一致 |
| `RegressionSet`：端到端回归 + 轨迹前缀边界集 + 统计指标口径 + p95/TTFT/成本基线 | 每次改动能跑回归并报"修了什么 / 没破坏什么" |
| 三态：`passed`=契约全满足；`partial`=主要目标达成但有未达成项；`failed`=硬判据不满足或命中一票否决 | 每类判据可独立复判 |
| 三类 Agent 判据样例：Coding=编译/测试；Research=引用可核验；Document=结构+事实核对 | 契约机制对三类通用 |

> 三类判据是 **S0 契约样例**，不等于第一版交付三个 Agent。`†` 数字来自总纲附录，属口径示例非本产品实测。

### L1 上下文层（第一版核心，真源规则见 §4.8）
| 需求 | 验收判据 |
|---|---|
| 静态前缀稳定、动态只追加末尾 | 连续两轮前缀字节相同 |
| 时间戳/租户/模式开关放缓存边界后 | 日志 diff 无运行时变量入前缀 |
| Skills 三层渐进披露（复用 Pi `DefaultResourceLoader`） | 未命中 Skill 正文不入上下文 |
| 状态栏由代码维护、插末尾 | 有状态栏投毒回归用例 |
| 压缩由 Pi 内置 Compaction 负责；MVP 只配阈值 / 挂 hook + 抽检，**不自研压缩管线** | 压缩前后回归无语义退化（抽检） |
| 上下文层注入三防线（S2a，MVP 必做） | 含注入指令的返回值不产生越权副作用 |
| 执行层受限执行（§4.10.4）：**S1 最小受限执行器 → S2a Windows ACL 正式移植** | 越权路径/命令被拦；`partial`/降级状态 UI 显式标注 |

> **真源修正（已用本地源码证伪）**：v0.2 的 `pi-agent-core/harness/*` 断言不成立——`@earendil-works/pi-agent-core` = `packages/agent/`（无 `harness/`），唯一 `harness/` 在 `packages/durable/src/harness/`。正确映射见 §4.13：Skills/提示词在 `core/resource-loader.ts`（L339–340 / L691 / L703）、`skills.ts`、`system-prompt.ts`；会话/压缩在 `core/session-manager.ts` 与 `core/compaction/`；循环与 fork 在 `core/agent-session.ts` / `agent-session-runtime.ts`。Host ContextEngine 只做编排，不改 Pi 内部消息数组。

### L2 知识记忆层（第一版搭接口）
通用层提供知识库连接器接口；芯片 RAG 在 MCU Domain Pack，按 §4.12 对接《芯片知识库契约草稿》（草案）。

### L3 工具层（第一版必做）
统一 Tool 模型；描述含"何时用 + 边界 + 例子"；三层安全 + 幂等；写操作统一走提案协议（§4.10）；**工具契约借鉴 DSH**：必填只读 `AbortSignal`、`ABORTED` vs `ABORTED_BEFORE_DISPATCH`、超时声明在 ToolDefinition、大输出 `SpillLocator` + `retrievalHint`（§4.14）。**承认排除内置工具的代价**：需自己实现文件编辑语义（可评估复用 Pi `core/tools/`），且**必须同步改写系统提示词**，否则模型仍会调用不存在的 `edit`/`bash`。

### L4 Harness/运行时层（第一版必做）
约束优先于指导；循环由 Verifier 终止并驱动重验（§4.7）；故障分类（API/工具/上下文/控制流）+ 恢复；**第一版承诺 Trace Replay（关键语义事件离线回放），不承诺 Execution Replay**（§4.9）。

### L5–L8
第一版全部不做：语音 / Computer Use、后训练、持续进化、多 Agent 编排。

---

## 4. 架构

### 4.1 四层
```
① Desktop UI (Electron + Vue3 + TS，样式资产复用 DSH，见 §4.15)
② Agent Host（自研核心）—— 见 §4.2 / §4.2a
③ Agent Runtime（Pi SDK，RuntimeAdapter 隔离）
④ Capability/Integration（Model / MCP / Tools / Skills / FS / Terminal / KB / 外部应用）
```
**保留不变**：`packages/domain` 不许依赖 Pi，只有 `packages/runtime-pi` 依赖；复用 Pi 的 Agent Loop / Session Tree / Compaction / ResourceLoader。**DSH 不在这四层中**——只是参考实现库（§4.14）。

### 4.1a 职责归属表（v0.6 新增；v0.7 修正畸形行，实为 **13 项**）

| 能力 | 最终归属 |
|---|---|
| Agent Loop | **Pi** |
| 模型调用 | Pi Provider + **Host 配置** |
| 对话历史 | **Pi `SessionManager`**（唯一真源） |
| Agent Profile / AgentRevision | **Host** |
| Task / Run / attempt | **Host** |
| SuccessContract / Verifier / RegressionSet | **Host** |
| Tools | **Host 注册，Pi 调用** |
| MCP Server 管理 | **Host** |
| Skills 选择策略 | **Host** |
| Skills 加载 | **Pi `ResourceLoader`** |
| 执行权限 | **Host Policy + 执行隔离层** |
| Trace Replay / 事件审计 | **Host EventStore** |
| 桌面样式资产 | **DSH CSS 参考**（§4.15），组件层 Vue 自研 |

**关键约束**：Host 的 SQLite 是**产品数据真源**，Pi `SessionManager` 是**对话历史真源**；**不要为了统一存储把 Pi 消息数组完整复制进 Host 数据库**。Host 只记录每个 Pi Session 文件的位置、分支与映射关系，并处理两边写入失败的恢复（§4.8）。

### 4.2 Agent Host 模块
| 模块 | 职责 |
|---|---|
| AgentMgr | Agent Profile 编辑 + AgentRevision 快照（全局） |
| WorkspaceMgr | 工作空间、文件范围、项目上下文、环境证据 |
| SessionMgr | 会话生命周期、分支、恢复、绑定 `revisionRef`（历史权威在 Pi） |
| TaskMgr + RunMgr | Task 聚合状态、Run 状态机、attempt 序列、后台执行 |
| **Verifier** | 执行 SuccessContract 的唯一批准者；校验 `report_completion`；三态 + 证据 + 修复条件；挂 `agent_before_settle` |
| **SuccessContract / RegressionSet** | 确定性验收契约、统计指标口径、回归资产、p95 / TTFT 基线 |
| ContextEngine | 上下文编排（loader override、状态栏、压缩阈值），不改 Pi 内部数组 |
| ToolRegistry | 注册 `propose_*` / `apply_*` / `exec_command` / `report_completion`；工具集排除与系统提示词同步 |
| SkillManager | Skills 选择与过滤（加载由 Pi `DefaultResourceLoader`） |
| McpManager | MCP 连接/认证/工具发现（Host 统一管理） |
| PolicyEngine + ApprovalService | 权限分级 + **ProposalStore** + 审批挂起 / 超时 / 重启作废（第一版只接**一个**审批服务，§5.1） |
| EventStore | **Host 语义事件** append-only JSONL（对外审计/回放唯一真源）+ 索引（§4.9） |
| ArtifactMgr | 交付物与 diff 管理 |
| RuntimeAdapter | 运行时抽象（§4.3） |

### 4.2a Verifier / SuccessContract / RegressionSet
- **（C1 修订）`successContract` 只约束 `task` 模式的 Agent Profile**：无 contract 的 task-mode Agent 不允许进入 `running`；`chat` 模式**不进 Verifier**，改用轻量 `ChatCompletionPolicy`（仅为 Session 配置字段，**不新增模块 / 服务**）。chat 也创建 Run 以便审计，但 `successContract` 为空、不产生 `verifier.*` 事件；
- 每个 Domain Pack 必须自带 `verifierSet`（至少一个确定性验证器）；**`successContracts` 只约束 Pack 内的 task-mode profiles**；无 `verifierSet` 的 Pack 不允许安装，仅含 chat-mode profiles 的 Pack 不要求 `successContracts`（§4.12 同步）；
- Verifier 独立，**模型无权修改**验证器、回归集、发布门槛与审计日志。
- **完成声明协议**：Host 工具 `report_completion(summary, evidenceRefs)`；模型只有调用它才表达"我完成了"（仅 `task` 模式，见 §4.7）。
- 契约结构（v0.6 修订：移除 `Best@k`，统计指标移到 RegressionSet；v0.7 补 `ChatCompletionPolicy`、统一 `Pass^1` 口径）：
```ts
interface ChatCompletionPolicy {   // chat 模式轻量完成判据；仅配置字段，不新增模块
  maxTurns: number
  idleTimeoutMs: number
  toolAllowlist: string[]         // 只读、无副作用；禁止 apply_* / exec_command / 外部写
}
interface SuccessContract {
  deterministicChecks: string[]          // 单次 Run 的确定性断言 id（引用 verifierSet）
  vetoes: string[]                       // 命中即 failed 且不重试
  thresholds: { maxTokens: number; maxElapsedMs: number; maxCost: number }
  verifierSet: string[]
  humanGate: boolean
}
interface RegressionSet {
  metric: 'Pass^1' | 'Pass^k' | 'Pass@k'  // Best@k 暂移除；与 §3 的 Pass^1 口径统一
  k?: number
  sampling?: 'independent' | 'consecutive'
  cases: string[]
  baselines: { p95LatencyMs: number; ttftMs: number; totalTokens: number; cost: number }
}
interface VerifierResult {
  outcome: 'passed' | 'failed' | 'partial'
  evidenceRef: EvidenceRef[]
  failureClass?: 'api' | 'tool' | 'context' | 'control_flow'
  repairConditions: string[]     // 重验续跑时作为 append entries 的内容
  unmetItems: string[]           // partial 必须列出
  retryable: boolean             // partial 恒 false
  budgetUsed: { rounds: number; tokens: number; elapsedMs: number }
}
```

### 4.3 RuntimeAdapter
```ts
type SessionId = string
type RunId = string
type EventCursor = { sessionId: SessionId; seq: number } | string
type SteerDisposition = 'queued' | 'handled'

interface RuntimeAdapter {
  createSession(cfg: SessionConfig): Promise<SessionId>
  restoreSession(id: SessionId): Promise<SessionId>
  sendMessage(sessionId: SessionId, msg: UserMessage): Promise<RunId>
  steer(sessionId: SessionId, mode: 'steer' | 'followUp', msg: UserMessage):
    Promise<{ disposition: SteerDisposition; runId: RunId }>
  abort(runId: RunId): Promise<void>
  forkSession(sessionId: SessionId): Promise<{ sessionId: SessionId; forkFromEventId?: string }>
  dispose(sessionId: SessionId): Promise<void>
  subscribeEvents(sessionId: SessionId, since?: EventCursor): AsyncIterable<AgentEvent>
  getCapabilities(): RuntimeCapabilities
  getPlatformCapabilities(): PlatformCapabilities
}
interface RuntimeCapabilities {
  streaming: boolean; session_resume: boolean; session_fork: boolean
  steer: boolean; abort: boolean; structured_output: boolean
  sub_agents: boolean       // Pi 官方无内置子 agent → false
}
interface PlatformCapabilities {
  verifier: boolean; sandbox: boolean; human_approval: boolean
  sub_agent_isolation: boolean; audit_trail: boolean
}
```
**说明**：`sendMessage` 立即返回 `runId`（后台启动 `session.prompt()` 不 await，官方 `prompt()` 跑完才 resolve，Host 自己维护活跃 Run 表）；`steer/followUp` 返回 `"queued"|"handled"`，作用于当前 Run 不产生新 RunId；`abort(runId)` 而官方 `abort()` 是 session 级，Host 维护 `runId↔活跃操作` 映射，第一版同 Session 只允许一个活跃 Run；`forkSession` 返回新 Host id，Pi `AgentSessionRuntime` 替换 active session 后**订阅必须重绑**，事件 `seq` 从 1 重启并带 `parentSessionId`；`EventCursor` 为 `(sessionId, seq)` 复合游标；审批台/验证结果由 `getPlatformCapabilities()` 决定，永远存在，UI 不得因 Runtime 不支持而隐藏。

### 4.4 Pi 嵌入要点（按本地源码 `2a32a605`）
- 官方 `@earendil-works/pi-coding-agent`（Node ≥ 22.19 或 Bun）；不建议 `@oh-my-pi`。
- 系统提示词定制（`DefaultResourceLoader`，loader 级、建会话前），依据 `examples/sdk/03-custom-prompt.ts` 与 `src/core/resource-loader.ts:339`：
```ts
const loader = new DefaultResourceLoader({
  cwd, agentDir: getAgentDir(),
  systemPromptOverride: () => basePrompt,       // 必须同步反映"实际可见工具集"
  appendSystemPromptOverride: (base) => [...base, statusBarBlock],
})
await loader.reload()
const { session } = await createAgentSession({
  cwd, resourceLoader: loader,
  sessionManager: SessionManager.open(sessionFile),
  tools: ['read', 'grep', 'find', 'ls', ...hostToolNames],
  customTools: hostTools,
})
```
  - `session.systemPrompt` 只读（`docs/sdk.md` L32）；`applySystemPromptOverrideToSession()` **不是官方 API**（本地全仓 0 命中）。
  - 白名单优先于黑名单（只读写法见 `examples/sdk/05-tools.ts`）；**`...hostToolNames` 是实现验证项，不是官方承诺**（本地 `docs/sdk.md:106` 未规定；实现层 `_applyToolLoadout` L1638–1644 取并集可能可行，M0 第 4 项验证）。
  - 内置 `write/edit/bash` 必须不进入可见工具集；排除后**必须同步改写 `basePrompt`**；编辑语义可评估复用 `core/tools/`。
- **两个可干预钩子**：`agent_before_settle`（`extensions.md:665`，final actionable boundary）→ Verifier；`tool_call`（`extensions.md:975/987/993`，可 block / 可 await / 可 mutate）→ 审批。`agent_settled` 与 `tool_execution_start` 都是**通知事件**，不能作为干预点。
- SDK 不自动加载 CLI 内置 MCP/ToolSearch/Codemode；MCP 由 Host 统一管理。
- 事件定义位置：`message_end`/`agent_end`/`agent_settled` 在 `docs/sdk.md` L92–94；`compaction_*`/`auto_retry_*`/`queue_update`/`entry_appended` 在 `src/core/agent-session.ts` L210–251。

### 4.5 数据与安全存储
| 数据 | 存储 |
|---|---|
| Agent / AgentRevision / Workspace / Session 索引 / Task / Run / attempt / Proposal / 审批 / 事件索引 | SQLite（Revision 与 Proposal 写入后不可变） |
| 轨迹**语义事件**（全量） | append-only `events.jsonl` + 索引（§4.9） |
| `model.delta` 流式内容 | 实时流推 UI，按块聚合另存 `deltas.jsonl`，不逐 token 进主流 |
| 原始快照 / 敏感原文 | 加密存储 + `payloadRef` 外置（§9.2） |
| Pi 对话上下文 | Pi `SessionManager`（不改内部数组） |
| 附件 / 产物 / API Key | 本地文件系统 / 系统凭据存储 |

**持久化健壮性（借鉴 DSH `session-persistence-jsonl`，§4.14）**：单条整行原子追加；每批 `fsync`、失败回滚到之前字节长度；撕裂尾部启动时截断到最后一个合法 `hash` 并记 `error` 事件；单写者排他锁（Windows 命名内核信号量）；`schemaVersion` 单调整数 + 相邻升级器链 + `ignorable` 字段吸收新词汇、未知类型显式守卫。**启动必须包含"孤儿 Run 扫描"**（§4.7）。第一版先只做"可靠追加 + 崩溃恢复"（§5.1）。

### 4.6 工程目录（pnpm monorepo）
```
agent-desktop/
├── apps/
│   ├── desktop/        (main / preload / renderer / styles/vendor ← DSH CSS 资产，§4.15)
│   └── agent-host/     (bootstrap / services / infrastructure)
├── packages/
│   ├── domain/             ← 不允许依赖 Pi
│   ├── runtime-contracts/  ← RuntimeAdapter / EventCursor / Capabilities
│   ├── runtime-pi/         ← 唯一允许依赖 Pi SDK 的包
│   ├── verifier/           ← SuccessContract / Verifier / RegressionSet
│   ├── event-store/        ← 语义事件 JSONL + 哈希链 + 索引
│   ├── proposal-store/     ← 不可变 Proposal + 幂等键
│   ├── context-engine/ tool-registry/ skill-manager/ mcp-manager/
│   ├── policy-engine/ approval-service/ artifact-manager/ model-manager/
│   └── sandbox/            ← S1 最小受限执行器 / S2a Windows ACL 移植 / 受控 RPC
├── capabilities/
│   ├── builtin-tools/      ← propose_* / apply_* / exec_command / report_completion
│   └── packs/              ← 领域包
└── infrastructure/  (database / storage / security)
```
**铁律**：`packages/domain` 不许依赖 Pi；只有 `packages/runtime-pi` 可以。**任何包不得 import `@deepseek-ai/*` 运行时依赖**（§4.14）。

### 4.7 完成判定状态机（触发机制 + 三态 + 中断恢复 + 对话/任务分层）

**Pi 侧机制**：`agent_settled` 是 "final and notification-only"（`extensions.md:665`），其 `{aborted}` 用于 `cancelled`；`agent_before_settle` 是 final actionable boundary，Verifier 作为内联扩展挂这里；**continuation 必须 append entries 或 queued message**——`agent-session.ts:2062-2080` 中 `result.continue=true` 但 `finalContext.canContinue=false` 会调 `_reportInvalidBoundaryContinuation`（L1066）判无效；abort 期间 entries 仍提交但 continuation 被抑制（`extensions.md:695`）。

**对话 / 工作任务分层（v0.6 新增）**：Session 带 `mode: 'chat' | 'task'`。
- `chat`：普通问答，**轻量响应完成判据**（由 §4.2a `ChatCompletionPolicy` 的 `maxTurns` / `idleTimeoutMs` 给出；模型正常结束即 `done`，不进 Verifier、不强制 `report_completion`、不下发 `awaiting_user`）；**（C1）工具集限定为只读白名单**，`apply_*` / `exec_command` / 外部写在 chat 模式一律禁止（ToolRegistry 按 mode 过滤，并在 `basePrompt` 同步反映可见工具集）；chat 模式下出现副作用视为缺陷，不计入完成判据；
- `task`：有交付物 / 副作用的工作任务，**必须**走 `SuccessContract` + Verifier；未调用 `report_completion` 而 Pi 自然停下 → `awaiting_user`（不验证、不判成功），由预算与空闲超时保护；
- **不得让工作任务用普通模型回答绕过 Verifier**；模式由创建 Session / 发起 Task 时确定并记入事件，运行中不可由模型自行切换。

```
pending → running ⇄ awaiting_verification
  running ──(工具预检)──> awaiting_approval ──approve──> running
                                      └─reject / timeout──> cancelled | failed
  task 模式 ──(未调用 report_completion 而 Pi 停下)──> awaiting_user
  awaiting_verification ──passed && humanGate──> awaiting_human_verification ──> done | failed
                        ──passed && !humanGate──> done
                        ──partial──> partial                    (终态，记 unmetItems)
                        ──veto──> failed                       (不重试)
                        ──retryable && 预算未耗尽──> running   (同 Run 下一 attempt)
                        ──预算耗尽──> failed
  chat 模式 ──模型正常结束──> done（轻量判据，不进 verification）
  任意活跃态 ──用户主动取消──> cancelled      (agent_settled.aborted=true)
  任意活跃态 ──进程崩溃 / 退出──> interrupted (重启扫描判定)
```

**规则**：
- 完成声明（task）：模型调用 `report_completion` 后只置 `awaiting_verification`，**永不直接 done**；
- Verifier 输出三态 + 证据 + 修复条件；`retryable` 且预算内回 `running`（通过 `agent_before_settle` continuation，携带 `repairConditions` 作为 append entries）；一票否决立即 `failed` 不重试；预算耗尽 `failed`。这是总纲 M4.2"循环由验证器终止"——**验证失败首先是继续循环的信号**；
- 人工门禁：`passed` + `humanGate` → `awaiting_human_verification` → 人工确认 → `done`。**人工只确认 Verifier 已通过的结论，不能把 `failed`/`partial` 翻成 `done`**；豁免走 §4.10 显式审批并留审计；
- `partial` 是终态，记 `unmetItems`，重跑须新建 Run；`TaskItem` 关联新 Run，原 Run 保留供审计；
- **attempt**：continuation 属同一 Run 的下一 attempt，记 `attemptId`/`parentAttemptId`，`seq` 继续递增，预算累计到 Run 级；Host 重新 `prompt()` 视为新 Run；
- **Task 状态**：`done`（全部关联 Run done）/ `partial`（有 partial 且无 failed）/ `failed`（任一 failed 且未豁免）/ `cancelled` / `interrupted`；
- **中断恢复**：启动扫描 SQLite 中 `running`/`awaiting_approval`/`awaiting_verification`/`awaiting_human_verification` 但无活跃 Host 进程的 Run → `interrupted`，**不判 done 也不判 failed**；未落盘 Proposal 作废，已批准未执行的 Proposal 因 `expiresAt` 与前置条件需重新校验；用户可显式选择"恢复/重试（新建 Run）/放弃"；
- 任何状态迁移产生一条 `run.state_changed` 事件（§4.9）。

### 4.8 Source-of-Truth 规则
| 对象 | 唯一真源 | Host 的角色 |
|---|---|---|
| 会话历史 / 消息数组 | Pi `SessionManager` | 只读投影，**不复制进 Host 数据库** |
| 压缩结果 / 系统提示词组装 / Skills 加载 | Pi（Compaction / effective prompt / `DefaultResourceLoader`） | 配阈值、提供 override 内容、选择过滤 |
| 系统提示词**内容** | Host（`DefaultResourceLoader` override） | 提供内容，经 Pi 组装 |
| 工具定义 | Host `ToolRegistry` | 真源在 Host，Pi 只消费 |
| **运行时轨迹（对外审计/回放）** | **Host EventStore 语义事件 JSONL** | 唯一对外真源 |
| Pi 会话文件 | 仅用于恢复模型上下文，不作审计证据 | 恢复用 |
| Session 配置版本 | Host `AgentRevision` | Session 绑定 `revisionRef` |
| 产品元数据 | Host SQLite | 真源在 Host |

**规则（v0.6 修订）**：v0.5 写"Pi 事件必须一对一无损映射、缺失即报错"，与"Host 语义事件、换 Runtime 不改 EventStore"冲突。本稿改为：**语义事件必须完备**（每个关键状态/工具/审批/验证阶段都有对应 Host 事件），Pi 原始事件只是**运行事实输入**，可 `ignored` 但须在映射表登记理由；不必逐条无损搬运。回放判定只认 Host 语义事件。DSH 会话日志同理只作参考，不引入其 Cordis 投影层。

**Session 双 id 映射**：`sessionId` 是 Host SQLite 稳定 id，Pi 侧对应 `sessionFile` + active leaf，映射表持久化；`restoreSession(hostId)` 先查映射再 `SessionManager.open(sessionFile)`，映射缺失即报不可恢复；fork 生成新 Host id + 新 Pi 分支，记 `parentSessionId`/`forkFromEventId`；删除 Host Session 时 Pi 文件默认归档；同一 Host Session 同时只绑定一个 Pi active session。**两边写入失败时**以 Host 语义事件为准恢复，Pi 侧按映射重放，不得静默新建空会话。

### 4.9 语义事件、回放等级与映射（v0.6 重写 / v0.7 补压缩事件与事件计数）

**回放等级**：
- **Trace Replay（第一版目标）**：不调用模型、不执行工具，按已记录**语义事件**重建时间线。验收："完整记录一次 Run 的关键执行轨迹，可离线回放状态、工具调用与验证结果，不实际触发外部副作用"。第一版**只记关键语义事件**，不做 Pi 内部事件一对一映射，不做 Execution Replay；
- **Execution Replay（不做）**：需完整请求、模型/Provider 版本、Tool/Skills 版本、Workspace 与外部服务状态，且结果可能不同、可能再次产生副作用（§11）。

**Host 语义事件类型（13 类，主类型，与 Runtime 无关；v0.7 补 `context.compacted` 与 `error`，表与 schema 枚举一致）**：
| 事件 | 意义 |
|---|---|
| `run.started` | Run 开始 |
| `model.requested` | 模型请求 |
| `model.responded` | 模型响应 |
| `tool.proposed` | 工具操作提案（无副作用） |
| `approval.requested` | 审批请求 |
| `approval.decided` | 审批结果（批准 / 拒绝 / 超时） |
| `tool.dispatched` | 真正派发执行 |
| `tool.completed` | 执行结果 |
| `verifier.completed` | 验证结果（三态） |
| `verifier.retried` | 验证失败后继续（仅 task 模式） |
| `context.compacted` | 上下文压缩结果（**只记引用与 hash**，见下方 payload 约束） |
| `run.state_changed` | 状态变更（含 `attemptId`） |
| `error` | 运行错误 / JSONL 撕裂尾部 / 重试类事件的错误侧 |

**事件 schema**（append-only `events.jsonl`，每行一条）：
```json
{
  "schemaVersion": "2.0",
  "eventId": "evt_...",
  "seq": 12,
  "ts": "ISO",
  "runId": "run_...",
  "attemptId": "att_...",
  "parentAttemptId": null,
  "proposalId": null,
  "approvalId": null,
  "sessionId": "ses_...",
  "sessionMode": "task",
  "parentSessionId": null,
  "taskId": null,
  "agentId": "agt_...",
  "agentRevisionId": "rev_...",
  "workspaceRef": "ws_...",
  "type": "run.started|model.requested|model.responded|tool.proposed|approval.requested|approval.decided|tool.dispatched|tool.completed|verifier.completed|verifier.retried|context.compacted|run.state_changed|error",
  "payload": { },
  "payloadRef": null,
  "payloadHash": "sha256:...",
  "toolCallId": null,
  "responseId": null,
  "latencyMs": 0,
  "usage": { "inTok": 0, "outTok": 0, "cacheHit": false },
  "errorClass": null,
  "evidenceRef": null,
  "prevHash": "sha256:...",
  "hash": "sha256:..."
}
```
- `payload` 支撑**结构复现**（工具调用序列与输入输出、验证结论、状态迁移前后值）；精确请求原文走 `payloadRef` 加密外置 + `payloadHash`；`evidenceRef` 用《芯片知识库契约草稿》§3 结构化对象 `{source_file, section, locator}`；
- `seq` per-session 单调递增，`since` 用 `(sessionId, seq)` 复合游标；fork 后新 Session 从 `seq=1` 重启，靠 `parentSessionId` 串联；
- **哈希链威胁模型**：第一版只检测意外损坏 / 截断 / 乱序，**不构成防篡改保证**（能写文件的攻击者可重算整条链）；外部锚定/签名留 v2（§9.3）；
- **实时流 vs 持久化流**：`model.delta` 完整推 UI、按块聚合另写 `deltas.jsonl`；主 `events.jsonl` 只记语义事件；索引只存 `eventId/seq/runId/attemptId/type/ts/hash`；
- **脱敏**：敏感字段"哈希 + 加密原文 / 外置引用"，不直接抹掉（§9.2）；
- **物理追加健壮性**见 §4.5（借鉴 DSH）。DSH 无事件级哈希链、无中立语义维度，故本 schema 自研。
- **（C4）`context.compacted` payload 必含**：`{ firstKeptEntryId, summaryRef, summaryHash, reason, trigger: 'threshold'|'manual', beforeTokens?, afterTokens? }`。**只记引用与 hash，不存摘要全文**——压缩结果的唯一真源是 Pi `SessionManager`（§4.8），Host 不得复制其消息数组；`summaryRef` 指向 Pi 会话文件中的压缩条目，`summaryHash` 供回放校验一致性。Trace Replay 依 `firstKeptEntryId` 重建「压缩后模型可见上下文边界」（M0-7 验收）；

**Pi 运行事实 → Host 语义事件映射**（允许 `ignored`，但必须登记理由；不再逐条无损搬运）：
| Pi 事件 | Host 语义事件 | 说明 |
|---|---|---|
| `agent_start` / `agent_end` | `run.state_changed` | `agent_end` ≠ 完成 |
| `agent_before_settle` | `verifier.completed` / `verifier.retried` | **仅 `task` 模式**；可干预边界，continuation 记 `verifier.retried`；chat 模式不产生验证类事件 |
| `agent_settled` | `run.state_changed` | 仅通知空闲；`aborted=true` → `cancelled` |
| `turn_start` / `turn_end` | `run.state_changed` | 逐轮边界 |
| `message_start` / `message_end` | `model.requested` / `model.responded` | `message_end` 为权威完成消息 |
| `message_update`（delta） | 实时流 + `deltas.jsonl` | **不进主事件流** |
| `tool_execution_start` | `tool.dispatched`（**仅当已批准并真正派发**） | 通知；不与 `tool_call` 重复记 `tool.call` |
| `propose_*` 工具调用 | `tool.proposed` | 生成不可变 Proposal，零副作用 |
| `tool_call` 扩展钩子（审批挂起） | `approval.requested` / `approval.decided` | 阻断/放行的决策点，记 `proposalId` |
| `tool_execution_end` / `tool_result` | `tool.completed` | 每次最终化调用的结果 |
| `compaction_start` / `compaction_end` | **`context.compacted`**（另记 `run.state_changed` 描述状态） | **（C4）**压缩改变模型可见上下文；必须带 `firstKeptEntryId` / `summaryRef` / `summaryHash`，否则 Trace Replay 无法重建压缩后的上下文边界 |
| `auto_retry_start` / `auto_retry_end` | `error` + `run.state_changed` | 携带 attempt / maxAttempts |
| `queue_update` / `entry_appended` | `run.state_changed` | 排队消息与 boundary 追加的修复条件 |
| `summarization_retry_*` / `bash_execution_update` | `error` / 观测流 | 归入重试与观测 |
| `session_info_changed` / `thinking_level_changed` | `ignored` | 仅 UI 状态，**登记忽略理由** |

> v0.5 的 `tool_execution_start` 与 `tool_call` 都映射 `tool.call` 造成重复语义，本稿按"提案 → 审批 → 派发 → 结果"拆成四个不同事件。

### 4.10 安全、提案协议与执行边界

**官方基线**：Pi `docs/security.md` — 工具以启动账户权限运行、不逐次征求批准、project trust 不构成边界、工作目录不限制路径。权限必须落在执行层。

#### 4.10.1 拦截点
- **统一拦截点 = `tool_call` 扩展钩子**（`extensions.md:975/987/993`）：可 `block: true`、可 `await`、可 mutate `event.input`；`tool_execution_start` 只是通知；
- **（C5）钩子按工具名分流**：`propose_*`（零副作用）**直接放行、不弹审批、不挂起**；只有 `apply_*` / `exec_command` / 外部写类工具在 `tool_call` 处挂起审批。§4.10.2 的「propose 不审批」以此为前提，实现时不得给 `propose_*` 也弹审批（R20）；
- M0 第 5 项验证的是**我们的审批集成**（超时/取消/拒绝/并发 sibling），不是"能否拦截"；
- `extensions.md:986` "**No re-validation after mutation**"：审批通过后 mutate `event.input` 会绕过批准内容 → **审批后禁止 mutate**，需改参数则重新生成 Proposal；
- `extensions.md:979` 并发 sibling 结果不保证可见 → 同一 `target` 的多个 Proposal 串行化或冲突检测。

#### 4.10.2 不可变提案协议（唯一流程，v0.6 收紧）

```
Agent 调用 propose_edit（只算 diff，零副作用，不需要审批）
   └─> ProposalStore 保存不可变提案（proposalId / diffHash / preconditionHash / expiresAt…）
Agent 调用 apply_edit
   └─> tool_call 拦截 → Host 检查 Proposal → ApprovalService（批准 / 拒绝 / 超时）
         └─> 通过：apply_edit 真正执行
               ├─ 重新校验前置状态 + diffHash + 幂等
               └─ Verifier 检查修改结果与 SuccessContract
```

- **propose 本身不审批**（无副作用），**审批只在 apply 真正执行前挂起一次**，避免重复审批或权限绕过；
- `tool_call` 与 propose/apply 不互斥：前者是拦截点，后者是"批准内容 = 执行内容"的协议；
- **字段分批（v0.6 修订）**：
  | 字段 | 阶段 | 理由 |
  |---|---|---|
  | `proposalId` / `diffHash` / `approvalId` | **S1 必需** | 标识与批准内容 |
  | **`preconditionHash`（本地文件写）** | **S1 必需，不再后移** | 审批后文件被其他程序改动时，只校验 diffHash 不能证明修改基础仍正确 |
  | `executedAt` 与幂等 | **S1 必需** | 防重复写入 |
  | `expiresAt`（默认审批有效期） | **S1 必需**（可先用固定默认值） | 防止陈旧批准被复用；重启恢复也依赖它 |
  | `policyVersion` 完整校验 | S2a 完善 | 权限策略版本化可后置 |
- `apply` 前重新检查（任一不满足即拒绝并要求重新生成提案）：① 已批准且 `approvalId` 存在；② 当前文件/资源仍满足 `preconditionHash`；③ `diffHash` 一致；④ 未超出审批范围；⑤ `executedAt` 为空；⑥ 未过 `expiresAt`；⑦ Run 未 `interrupted`/`cancelled`；
- **（C5）`preconditionHash` 输入定义（S1 必需，不得由实现各自发挥）**：
  | 场景 | hash 输入 |
  |---|---|
  | 单文件（≤ 8 MiB） | `sha256(fileBytes)`，**不含路径 / mtime / inode**（避免 stat 抖动与并发误判）；记 `hashMode: 'full'` |
  | 单文件（> 8 MiB） | `sha256(size + 分块 sha256 拼接)`，记 `hashMode: 'chunked'` 与 `chunkSize`，避免大文件全量读 |
  | 多文件 Proposal | 先按**相对路径字典序**排序，对 `(path, 单文件 hash)` 逐项拼接后取 `sha256`；目录不直接 hash，展开为文件列表 |
  | 命令 / 外部写 | `preconditionHash = null` + `preconditionKind: 'none'`，改用幂等键与（仅当服务原生支持）prepare / commit（§4.10.3） |
  `apply` 前按同一口径重算并比对，不一致即拒绝并要求重新生成提案；**hash 口径在 Proposal 生成时固化**，避免实现漂移；
- **幂等**：`proposalId` 为 SQLite 唯一键，`apply` 事务写 `executedAt`；重复调用返回首次结果；
- DSH `user-approval/README.zh.md:166` 明写"请求不携带工具参数"、L165"仅一次性授权，无撤销/授权存储"——这部分 DSH 没有实现，必须自研。

#### 4.10.3 三类写操作
| 类别 | 协议 | 说明 |
|---|---|---|
| 本地文件修改 | 完整 diff-before-write（§4.10.2），**S1 即含 `preconditionHash`** | 有真实前置状态可校验 |
| 本地命令执行 | Host 工具 `exec_command` | 命令 allowlist、cwd 约束、env/PATH 清洗、超时、输出上限、沙盒委托；借鉴 DSH 必填 `AbortSignal` / `ABORTED_BEFORE_DISPATCH` / `SpillLocator`+`retrievalHint` |
| 外部系统写（PR / 远程 API / 烧录） | **调用前审批 + 幂等键** | 通常不支持两阶段提交；只有服务原生提供 prepare/commit 才承诺两阶段，否则不宣称可回滚 |

#### 4.10.4 执行隔离：S1 最小受限执行器 → S2a Windows ACL
**事实修正**：DSH `sandbox-local/src/index.ts` 平台链含 `win32: ['windows-acl']` 且 fail-closed；Windows 有一等公民 OS 级后端，但自报 `enforcement: 'partial'`。

- **S1（解决施工矛盾，v0.6 新增）**：在 ACL 正式移植完成前，S1 使用**已验证的最小受限执行器**：只读路径白名单 + 命令 allowlist + 输出上限 + 超时 + `exec_command` 受控参数；**不开放任意 Shell 命令**。不能因为 S2a 未完成就让 S1 在完整用户权限下执行模型生成的命令。若最小执行器也不可用，S1 的"跑命令"退出判据改为"只执行 allowlist 内的编译/测试命令"，并显式记录降级；
- **S2a（正式移植）**：把 `packages/sandbox/sandbox-windows-acl` 的 Win32 调用序列移植到 `packages/sandbox/src/win32/`：`WRITE_RESTRICTED` 受限令牌 + 能力 SID + Low 完整性 + DACL + `KILL_ON_JOB_CLOSE`；三模式逐调用传策略；升权走封闭阶梯 + 一次性批准；**绕过测试**（符号链接 / Junction / Reparse Point / 硬链接别名 / 路径逃逸 / Shell 参数注入 / 子进程继承 / PATH 劫持）纳入 S2a 验收；
- **移植而非引包**：该 npm 包有 `@deepseek-ai/cordis` peer 与 `koffi` / `dsh-*` 依赖（§4.14 红线），只移植 FFI 序列；
- **必须照抄 `partial` 边界清单**：NTFS 硬链接别名、读取与网络不受限、AppContainer SID 目录对 Low 完整性子进程不可读、控制台隔离不可用；程序成功不证明完整强制能力；
- **降级路径**：ACL runner 能力检测失败 → 受限令牌 + 路径白名单 + 命令 allowlist + 提案协议，UI 显式标注"降级"，高风险默认拒绝并需显式开启；
- **容器为可选增强**：Docker / OpenShell / Gondolin 依赖用户环境；官方明确"只路由内置工具时扩展仍在 host"，自定义工具与第三方 MCP 必须同样委托或独立隔离；
- 第三方 Extension 第一版不加载进 Host 进程，走独立低权限子进程 + 受控 RPC；Electron `contextIsolation`、renderer 无 FS/IPC 直通，Main↔Host 校验身份/schema/权限票据/事件序号。

#### 4.10.5 审批与恢复协议
- `running` 中在 `tool_call` 挂起 → `awaiting_approval`；**超时 = 拒绝**；拒绝 → `cancelled`/`failed` 并保留现场；预检零副作用，拒绝即丢弃 diff；
- 审批记录以 `approval.requested`/`approval.decided` 关联 `runId`/`attemptId`/`proposalId`/`evidenceRef`；
- **借鉴 DSH `user-approval`**：Agent-scoped waterfall（首个 claim、其余 `next()` 委托）、断线重放 pending、`approval/asked`+`approval/decided` 双事件审计、无应答者/抛错 → `unavailable` 并**以拒绝关闭**（fail-closed）、审计事件提交失败则拒绝请求；`permission-presets` 把沙箱模式与审批策略捆绑为命名预设。**第一版只接一个审批服务**（§5.1），不实现多 Client waterfall；
- **重启恢复**：启动扫描孤儿 Run 置 `interrupted`；未落盘 Proposal 作废；已批准未执行的 Proposal 因 `expiresAt`/`preconditionHash` 需重新校验后才可继续。

### 4.11 版本与独立 Node 运行时
- pin `@earendil-works/pi-coding-agent` 精确版本（禁 `^`/`~`），`engines.node >= 22.19`，升级先跑 S0 回归；
- Pi 基线 `2a32a605`、DSH 移植基线 `fcc0ad462` 均固定在 `vendor-provenance.md`，不跟随上游自动升级；
- 独立 Node 进程：优先 Electron `utilityProcess`，备选 `ELECTRON_RUN_AS_NODE` / 随包 `node.exe`，测试覆盖打包后路径。

### 4.12 Domain Pack 契约
```
pack.manifest.json {
  id, version, agentProfiles[],
  tools[], mcpServers[], skills[],
  verifierSet[], regressionSet[], successContracts[],
  knowledgeConnectors[], permissionPolicy, isolation
}
```
无 `verifierSet` 的 Pack 不允许安装；**`successContracts` 只约束 Pack 内的 task-mode profiles，仅含 chat-mode profiles 的 Pack 不要求 `successContracts`（C1，与 §4.2a / §4.7 一致）**；MCU Pack 的 `knowledgeConnectors` 对接《芯片知识库契约草稿》§2 的 9 个接口 + §3 结构化 `EvidenceRef`（**草案**，按 `contractVersion` 版本化）；承接评审稿保留资产（facts 证据链 / fail-closed / 13 系列 facts / 19 MCP 工具 / Keil 编译与静态校验 / WPS 闸口 / 缺 SDK 降级）作为 MCU Pack 硬约束，不在通用层硬编码。

### 4.13 本地源码核查索引（Pi，离线）
> `[本地私有 Pi checkout]`｜HEAD `2a32a605a9f18a5f0191f65358a2e764b2f69fc7`（2026-11-05）｜干净。路径相对仓库根。

| 核查项 | 本地路径 | 结论 |
|---|---|---|
| SDK 行为 | `packages/coding-agent/docs/sdk.md` | L32 systemPrompt 只读；L40 SessionManager 权威；L64 prompt 跑完才 resolve；L68 steer/followUp 返回 queued/handled；L70 abort session 级；L92–94 message_end/agent_end/agent_settled；L106 工具集四参数 |
| 系统提示词 | `src/core/resource-loader.ts` L339–340/L691/L703；`examples/sdk/03-custom-prompt.ts` | 官方 `systemPromptOverride` / `appendSystemPromptOverride`；`applySystemPromptOverrideToSession` 全仓 0 命中 |
| 工具白名单 | `examples/sdk/05-tools.ts`；`docs/sdk.md` L106 | 只读写法；L106 未规定"传 tools 须列自定义工具名"（v0.3 措辞已撤回） |
| 自定义工具名 | `src/core/agent-session.ts` L1638–1644 `_applyToolLoadout` | 可能可行，属 M0 验证项 |
| 可干预钩子 | `docs/extensions.md` L665/L675–687/L695；`agent-session.ts` L1035–1071/L2062–2080 | `agent_before_settle` 可 append entries + continuation；`agent_settled` 仅通知；**continuation 需 `canContinue=true`**；abort 时抑制 |
| 工具拦截点 | `docs/extensions.md` L364/L975/L979/L986–987/L993 | `tool_call` 可 block / async await；**mutation 后不再校验**；sibling 结果不保证可见 |
| 会话事件枚举 | `src/core/agent-session.ts` L210–251 | compaction / auto_retry / queue_update / entry_appended / agent_settled{aborted} |
| 会话 / 分支 | `examples/sdk/11-sessions.ts`、`13-session-runtime.ts` | fork 后订阅必须重绑 |
| MCP 扩展 | `examples/sdk/14-codemode-mcp.ts`；`docs/sdk.md` L116 | SDK 不自动加载 CLI 内置扩展 |
| 包名 ↔ 目录 | `packages/*/package.json` | `pi-agent-core` = `packages/agent/`；唯一 `harness/` 在 `packages/durable/` |
| 核心模块 | `src/core/`：`agent-session*.ts`、`session-manager.ts`、`resource-loader.ts`、`skills.ts`、`system-prompt.ts`、`compaction/`、`tools/` | 可评估复用 `tools/` 编辑语义 |
| 安全 / 隔离 | `docs/security.md`、`docs/index.md`、`docs/containerization.md` | 无内置沙箱；Gondolin 需 Node ≥23.6 + QEMU；仅路由内置工具时扩展仍在 host |
| 版本核对 | `git rev-parse HEAD` | 核对 npm pin 是否同源 |

**使用约定**：Pi 行为争议先查本表；与安装包 `.d.ts` 不一致时以安装包为准并回填本表与 §8 R10。

### 4.14 DSH 借鉴索引（离线，参考实现库）
> `[本地私有 DSH checkout]`｜MIT｜HEAD `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（0.2.2-rc.1）｜**工作区干净**（C2，2026-11-10 复核：`git status --porcelain` 0 条；HEAD 未变；reflog 仅 1 条 2026-11-06 clone 记录；无 stash、无 diff；当前无 diff 可快照）。**移植基线仅取本主工作区**，其他本地工作区的未提交改动不作为移植来源。**实测 383/410 个 `package.json` 引用 `@deepseek-ai/cordis`**（口径 `rg -l '@deepseek-ai/cordis' -g package.json | wc -l`，2026-11-10；旧稿「370 个包」口径不明，作废），任一业务包都会拖入第二个运行时。

| 档位 | DSH 能力 | 本地路径 | 对应本稿 | 引入依赖 |
|---|---|---|---|---|
| **① 直接复用** | Windows 打包/签名/更新链路（electron-builder、NSIS、EV 签名、blockmap 差分、强制更新） | `apps/desktop/electron-builder.config.mjs`、`scripts/package-target.ts`、`installer/*.nsh`、`windows-signing/`、`publishing/` | §9.1 / M0-A | **否** |
| **① 直接复用（v0.6）** | **桌面端样式资产**：`ui-theme` token 与基础 CSS、`ui-primitives` CSS Modules、窗口框架样式 | `packages/client/ui-theme/src/styles/`、`packages/client/ui-primitives/src/*.module.css`、`apps/desktop/renderer/*.css` | **§4.15** | **否**（纯 CSS） |
| **① 可选** | `vendor/cordis@4.1.0`（MIT，依赖极少） | `vendor/cordis/` | 将来插件化（第一版不做） | **第一版不引** |
| **② 移植 / 借鉴** | Windows ACL 受限令牌序列 + `partial` 边界清单 | `packages/sandbox/sandbox-windows-acl/`、`sandbox-local/src/index.ts`、`sandbox-policy/` | §4.10.4 / §7-3 | **否**（移植 FFI） |
| **② 借鉴** | JSONL 持久化健壮性、单写者锁、版本迁移链 | `packages/session/session-persistence-jsonl/`、`session-format-v*/` | §4.5 / §4.9 | **否** |
| **② 借鉴** | 工具契约（signal / ABORTED_BEFORE_DISPATCH / SpillLocator / pre-execute 门禁） | `packages/core/tools/`、`guard/timeout-policy/`、`spill/` | §3 L3 / §4.10.3 | **否** |
| **② 借鉴** | 审批 waterfall 双事件与 fail-closed | `packages/interaction/user-approval/`、`permission-presets/` | §4.10.5 | **否** |
| **② 借鉴** | Electron 生命周期（最小 preload、单实例锁、退出前任务查询） | `apps/desktop/src/{main,ipc,host-process,windows-layout}.ts` | §9.5 | **否** |
| **② 借鉴设计** | profile/bundle 有序 patch 层、manifest 纯数据 | `packages/bundle/`、`2026-08-05-profile-plugin-bundles.zh.md` | §4.12 | **否** |
| **③ DSH 也没有** | 无独立评估器（**铁律 3 反例书证**） | `packages/goal/goal/README.zh.md:159`、`packages/experimental/tool-ralph/README.md:161` | §9.3 / §0.2 | 自研 |
| **③ DSH 也没有** | 无 SuccessContract / 三态 / 不可变 Proposal / diffHash / preconditionHash / 幂等 apply | `user-approval/README.zh.md:165-167` | §4.2a / §4.10.2 | 自研 |
| **③ DSH 也没有** | 无事件级哈希链、无中立语义事件维度 | `session-persistence-jsonl/`、`session-query/` | §4.9 / §9.3 | 自研 |
| **③ 未找到等价** | AgentRevision 配置快照 | — | §2.1 | 自研 |

**红线**：
- 任何包**不得 import `@deepseek-ai/*` 运行时依赖**；`vendor/cordis` 第一版不引；
- **必须建立并维护 `vendor-provenance.md`**（C2）：当前基线为**干净工作区**，各条目 `worktreeDiff = none`；**每次移植前仍须重跑 `git status --porcelain` 并记录时间戳**，若出现改动则把 `git diff` 快照落到 `vendor-snapshots/` 并把该条改为 `included`。每条记录源 commit、是否包含工作区修改、源文件→目标文件、修改摘要、MIT/OFL 许可、维护责任人、验证项；
- 移植 pin `fcc0ad462`、保留 DSH MIT `LICENSE` + `THIRD_PARTY_NOTICES.md`；DSH 是开发者预览、有破坏性变更；
- DSH 会话日志 / 投影层 / Cordis 服务**不移植**，只参考持久化与版本迁移设计；
- **③ 档是差异化，不得后移到 L0 之后**（§0.2 / §1 / §5）。

### 4.15 桌面端样式复用（v0.6 新增，用户建议）

> **决策**：桌面端**样式层直接复用 DSH**，避免重复造轮子；**组件层仍用 Vue3 自研**。这是纯静态 CSS 资产复用，不构成引入 DSH 运行时，与 §4.1 四层架构不冲突。

**可复用资产（均已本地核实）**：
| 资产 | 路径 | 内容 |
|---|---|---|
| 主题 token / 基础样式 | `packages/client/ui-theme/src/styles/` | `base.css`（`:root` 字体栈、圆角、动效曲线）、`design-platform.css`（亮/暗 `--dsw-alias-*` token，L182/L199 亮色、L306/L323 暗色）、`focus.css`、`scrollbar.css`、`shiki.css`、`corner-shape.css`、`onboarding.css` |
| 品牌字体（**仅字体文件，非品牌标识**） | `ui-theme/src/styles/brand-font.css`、`Montserrat-*.woff2`、`Montserrat-OFL.txt` | SIL OFL 授权，须随附许可文本 |
| 组件视觉样式 | `packages/client/ui-primitives/src/*.module.css` | Button / Input / Modal / Menu / Toast / Tooltip / `DiffBlock` / `TerminalBlock` / `RiskConfirmation` / `CodeCard` / SegmentedControl 等 40+ CSS Modules |
| 窗口框架与弹窗样式 | `apps/desktop/renderer/*.css`（welcome / update）、`packages/client/ui-layout/` | 窗口框架、欢迎页、更新页、布局栅格 |
| 布局骨架参考 | `packages/client/ui-sidebar/`、`ui-conversation/src/client/skeleton/*.module.css` | 侧栏 / 会话区布局参考（**只看样式与结构，不搬 `.tsx`**） |

**边界（必须遵守）**：
1. DSH 客户端是 **React + CSS Modules**（`.tsx` + `.module.css`），本产品是 **Vue3**。只复用**纯 CSS 与 token**；React 组件逻辑一律不搬，Vue 组件按同一套变量名 / class 语义重写；
2. CSS Modules 的构建期哈希类名需在 Vue 侧工程适配（`css-loader modules` 或改写成全局 class + CSS 变量），落地方式在 M0-C 验证；
3. **品牌 seam**：`packages/client/ui-brand-official/` **禁止复用**——其 `README.md:44` 明写"自有身份的部署不组合本包，而应组合另一个占据 sidebar slots 与 `conversation.hero.frame` 的包"。官方名称、鲸鱼插画、logo、hero 装饰、安装器多语言文案、图标、`protocols[0].name` 全部替换为自有资源（§9.1）；
4. **token 完整性风险**：`base.css` 注释声明部分基础变量来自上游 `deepsuite theme/global.css`；复用时必须做一次 **`var(--dsw-*)` 引用完整性扫描**，缺失项由本项目补齐并记入 `vendor-provenance.md`（M0-C）；
5. 合规：DSH MIT（`LICENSE` + `THIRD_PARTY_NOTICES.md`）、Montserrat **SIL OFL**（随附 `Montserrat-OFL.txt`）；不得暗示官方背书；
6. 所有样式移植条目在 **`vendor-provenance.md`** 登记（DSH-001/002/003），指定维护责任人。

**不做**：不复用 DSH 的 React 组件、Cordis 插件式 UI 组合、`ui-brand-official`、官方品牌资源；不为了样式一致把 DSH 客户端运行时搬进本项目。

---

## 5. 落地路线（分四批，先 DSH 成熟实现、后自研增强，L0 例外）

### 5.0 施工原则
- **采纳**：DSH 已成熟、错误成本高的基础设施与样式资产优先照其实现做；
- **例外**：**L0 契约层（SuccessContract / Verifier / 完成状态机 / RegressionSet）必须第一批**（§0.2 / §1）；
- **自研拆两层**：**不可后移地基** = L0 契约、`report_completion`、状态机、S1 最小 Proposal（含 `preconditionHash` / `expiresAt` / 幂等）；**可后补增强** = `policyVersion` 完整校验、AgentRevision 完整版、Trace Replay 完整分级、哈希链防篡改、外部可验证性；
- **按依赖与风险排期**，不机械按"DSH / 自研"两类排列；不采用"先 DSH 宿主后迁移"（§0.2）。

### 5.1 第一版边界（v0.6 新增，控制过重）
| 档 | 内容 |
|---|---|
| **必须实现** | Pi 集成、1 个通用 Coding Agent、Workspace / Session / Run、工具注册、MCP、**基础 Skills**、Proposal 审批（含 `preconditionHash`）、确定性验证、**基础事件持久化与执行恢复**、`chat`/`task` 分层（含 chat 只读工具白名单） |
| **可简化** | AgentRevision 只存配置快照 + Hash；Trace Replay 只记关键语义事件；审批 waterfall 第一版**只接一个审批服务**（不做多 Client）；JSONL 先做可靠追加 + 崩溃恢复（哈希链只检测损坏）；`expiresAt` 先用固定默认有效期 |
| **后续增强** | 复杂插件系统、Pack 分发、多 Runtime、完整防篡改、Execution Replay、多 Agent、复杂容器化、`policyVersion` 完整校验 |

> **`preconditionHash` 与文件并发修改保护不为缩短第一版而延期**（v0.5 评审明确要求）。

### M0 前置小门禁：DSH 借鉴评估（不计入十项）
| 项 | 判据 |
|---|---|
| M0-A1 | 以 `electron-builder.config.mjs` + `package-target.ts` 为基线，裁剪出自有品牌 Windows 打包脚本并产出 **`:dir` 产物**（基础打包）；`productName` 由本项目薄入口自行覆盖为**暂用名 `McuStudio Harness`**（C2，不依赖任何本地未提交 diff；正式发布前替换，R22） |
| M0-A2 | **NSIS 安装器**单独验收（安装/卸载/多语言文案已替换） |
| M0-A3 | **EV 签名 + 时间戳、差分更新**单独验收（无证书时用模拟配置验证链路并标注未实签） |
| M0-B | Windows ACL Win32 序列独立 PoC：在 Electron `utilityProcess` 下 spawn 受限子进程，验证 `read-only` / `workspace-write` 两模式，记录 `partial` 边界实测；**退出判据加严**：§4.10.4 所列 **8 类绕过测试至少 6 类有结果**（通过或明确失败），未覆盖项在 §8 登记（旧稿「6 类」与 §4.10.4 实际清单不符，已校正）；**不阻塞 S1** |
| **M0-C（v0.6 新增）** | 样式资产复用验证：导入 §4.15 的 CSS 资产，做 **`var(--dsw-*)` 完整性扫描**、CSS Modules 在 Vue 侧的工程适配、`ui-brand-official` 残留检查，产出可渲染的最小页面 |

> M0-A/B/C 失败不否决路线，但须在 §8 登记并回到 §7 重新裁决（A → 打包基线；B → §7-3 隔离方案；C → §7-7 样式边界）。

### M0 门禁（前置硬门禁，**十项**）
三个轻量 PoC（Coding / Research / Document 各一场景，**不是三个完整 Agent**），**10 项判据，覆盖 5 类能力**；逐项给可复现证据：

| # | 判据 | 通过标准 |
|---|---|---|
| 1 | 非 Coding 场景不被默认行为束缚（可度量） | 三场景各只用自定义工具完成一个任务，产出"默认提示词/工具干扰项 + 规避方式"对照表；任一场景必须重写 Pi 内置工具才能跑通 → FAIL |
| 2 | `systemPromptOverride` 后前缀字节稳定 | 连续两轮请求前缀字节完全相同 |
| 3 | 压缩 hook / 阈值可接 | 只验可配置，不实现自研压缩管线 |
| 4 | 工具统一注册与白名单组合 | 内置 `write/edit/bash` 不可见；`tools` 白名单携带自定义工具名有实测结论 |
| 5 | `tool_call` 中 `await` 外部审批的集成 | 有"挂起 / 超时 / 取消 / 拒绝 / 并发 sibling"五类证据 |
| 6 | 会话恢复 / 分支后事件订阅可重绑 | fork 后能收到新会话事件，无丢事件 |
| 7 | 语义事件可离线回放（Trace Replay 级） | 断网回放一次 Run，状态/工具调用/验证结果可重建，不触发外部副作用；语义事件表每一项有去向，`ignored` 项登记理由；**（C4）含压缩样本时，依 `context.compacted` 的 `firstKeptEntryId` / `summaryRef` / `summaryHash` 可重建压缩后模型可见上下文边界** |
| 8 | **`agent_before_settle` 重验循环**（v0.6 加严） | append entries + continuation 驱动"验证失败→修复→重验"至少一轮；验证 `canContinue` 约束、预算终止、abort 抑制；**并额外验证**：(a) 验证失败但 Pi 上下文已不允许继续时能安全暂停上报；(b) 验证通过后模型仍在生成时不产生重复执行 |
| 9 | 崩溃恢复 | 模拟进程退出后重启，孤儿 Run 判 `interrupted`，不误判 done/failed；未完成 Proposal 作废 |
| 10 | **最小受限执行器 + ACL PoC**（v0.6 修订） | S1 用的最小受限执行器接入 `exec_command`，越权路径/命令被拒、**任意 Shell 未开放**；M0-B 的 ACL PoC 有独立证据（**不要求 M0 阶段完成正式集成**，正式集成与绕过测试在 S2a） |

> 不过则按 §0 回退。M0 是能力验证，不是产品交付；第一版仍只做 1 个 Agent。
> **离线约定**：先按 §4.13（Pi）与 §4.14（DSH）索引静态核查，再写 PoC，全程无需联网。
> **顺序约束**：§4.7 / §4.10 机制修订已入稿（v0.6）、**本稿 C1–C6 收敛条件全部闭合**、且 §5.0 的 L0 例外不被排期挤掉，才开始 PoC。**C1（状态机 / 契约）与 C4（事件模型）未闭合前不得写 M0 代码**，否则状态机与事件模型返工。

### 阶段一 MVP（四批，按依赖与风险）

| 批次 | 来自 DSH 成熟实现（先做） | 自研部分 | 退出判据 |
|---|---|---|---|
| **S0 契约（最先，不可后移）** | — DSH 无独立评估器 | ★ `SuccessContract` + `Verifier` + 完成状态机 + `RegressionSet`（统计口径 + p95/TTFT 基线）；`chat`/`task` 分层 | 模型谎称完成，Verifier 能识别；三类契约样例可独立复判 |
| **S1 闭环（工程基础 + 垂直闭环）** | JSONL 可靠追加 + 崩溃恢复、必填 signal / `ABORTED_BEFORE_DISPATCH` / `SpillLocator`、单一审批服务、Electron 最小 preload / 单实例锁 / 退出前任务查询 | Pi + Host + ToolRegistry（`propose_*`/`apply_*`/`exec_command`/`report_completion`）+ 循环 + 完整状态机 + **最小 Proposal（含 `preconditionHash` / `expiresAt` / 幂等）** + **最小受限执行器** + 基础语义事件 | 「读取文件 → 修改提案 → 用户审批 → 执行 → **执行 allowlist 内的编译/测试命令** → 验证」跑通；越权命令被拒 |
| **S2a（上下文与安全增强）** | **Windows ACL 正式移植 + 绕过测试**、单调整数版本 + 相邻升级器链 | 静态前缀 + 缓存边界 + Skills 渐进披露 + 状态栏 + 上下文三防线 + `AgentRevision` 最小快照 + `policyVersion` 校验 | 路径逃逸/硬链接别名被阻断；上下文稳定；Skills 按需加载 |
| **阶段二（增强）** | 容器化隔离（可选） | 完整 Proposal（策略版本/精细过期）、Trace Replay 完整分级、哈希链防篡改、外部可验证性、MCU Domain Pack | 按 §4.12 / §9.3 验收 |

**（C6）并行工程轨道，不进 S1**：打包 / 签名 / 更新（M0-A1 / A2 / A3）与样式资产复用（M0-C）与 S1 功能闭环**无依赖关系**，单独排期、单独验收，**不构成 S1 退出判据，也不列入 S1 范围列**。S1 只保留「读取 → 提案 → 审批 → 落盘 → 跑 allowlist 内命令 → 验证」，避免第一版被 CSS Modules 适配与安装器链路拖住。

- **不做 S2b**：自研压缩管线 / 子 Agent 隔离 / 熔断器延后；压缩用 Pi 内置，MVP 只配阈值与抽检回归。

### 阶段二：MCU Domain Pack
建库 Agent + 代码 Agent + 知识库连接器；按 §4.12 承接 facts / 编译验证 / 人工闸口；**§7-4 已裁决方向（2026-11-10）：先定实体模型与 Query Layer 最小集，不批准契约定稿**；契约仍为 v0.1 草案、按 `contractVersion` 版本化，阶段二定稿后锁定。允许用 DSH profile 跑 MCU 领域最小闭环作能力验证（§0.2 例外）。

### 阶段三：平台化
Task 后台执行 / Pack 分发 / RuntimeAdapter 扩展 / 多 Agent（过信息增量 + 成本判据）/ 插件市场（届时再评估 `vendor/cordis`）。

---

## 6. 需求 → 章节对照
| 要做的事 | 查哪章 |
|---|---|
| 静态前缀 / 缓存 / 渐进披露 / 状态栏 / 压缩 / 注入 | `02-上下文工程` §2 / §5 / §6 / §7 / §4 |
| 记忆提炼 / RAG | `03-用户记忆和知识库` §1–§3 |
| 双层记忆架构 | `03-用户记忆和知识库` **§5.3 / §8.3** |
| 工具 ACI / 描述 / 参数 / 安全 | `04-工具` §2 / §6 |
| Harness 四组件 / 故障恢复 / 七工具 | `05-Coding-Agent与通用Agent` §1 / §2 / §2.4 |
| 成功定义 / 评估环境 / Rubric / LLM-Judge | `07-Agent的评估` §1–§3 |
| 失败归因与回归资产 | `07-Agent的评估` §4 |
| 观察与动作空间（暂缓） | `06-交互` |
| 后训练（暂缓） | `08-模型后训练` |
| 持续进化（暂缓） | `09-Agent的持续进化` |
| 多 Agent（暂缓） | `10-多Agent协作` §1–§2 |

> 工作区另有 `内部资料，见私有归档`（合并版，标题带章号前缀）。本表仍以分章文件为基准；若改以合并版为准，需同步改锚点。

---

## 7. 用户裁决记录（2026-11-10；不得由文档或外部评审代答）

> **裁决来源**：用户 2026-11-10 指令「待用户裁决……都按照建议做」。下表「裁决」列即按原「建议」列逐项落地的结果；「外部评审建议」列按本节标题**仅作参考，不构成裁决依据**。
> **暂用名 / 未决项**：#2 的原「建议」是「由用户定」。用户 2026-11-10 追加指令「品牌的随便先生成一个，后续再定，先用 `McuStudio Harness`」——据此登记**开发期暂用名**；但用户明示「后续再定」，故**最终品牌名仍未裁决**，不得把暂用名写成定稿。外部评审「另取品牌」标注「非裁决」，未采纳。定名时须同步 §0.1 消歧、§9.1 商标合规、安装器多语言文案与 `productName`（R22）。

| # | 事项 | blocking | 影响 | 原建议 | **裁决（2026-11-10）** | 外部评审建议（**非裁决**） |
|---|---|---|---|---|---|---|
| 1 | **ADR-001 路线反转是否批准** | **M0** | 不批准则回评审稿 v0.3 的 DSH 主线，v0.2–v0.7 归档 | 批准后声明评审稿路线章节作废 | **批准**。Pi SDK + 自研 Electron/Vue 壳为现行路线；评审稿 v0.3 路线章节即日起作废、资产约束章节保留（§0 旧稿处置生效）；ADR-001 状态改为「已批准」 | ChatGPT：建议批准 |
| 2 | 品牌名是否沿用 `McuStudio` | 阶段一 | 涉及既有裁决与 MIT/商标合规；若不用需声明该裁决作废并消歧 §0.1 | 由用户定 | **开发期暂用 `McuStudio Harness`**（用户 2026-11-10 指定，provisional）；**最终品牌名仍待用户裁决**（用户明示"后续再定"）。未沿用 `McuStudio` 原名；§0.1 已登记三处消歧，定名后同步 §9.1 商标合规与安装器多语言文案，风险见 R22。**不阻塞 M0** | ChatGPT：建议另取品牌（**非裁决，未采纳**） |
| 3 | 隔离方案选择 | **M0** | (a) Windows ACL 原生 + 弱降级兜底；(b) 只做弱降级；(c) 追加容器依赖 | **建议 (a)**，接受 `partial` 边界 | **采纳 (a)**：Windows ACL 原生受限执行 + 弱降级兜底；接受 `enforcement: 'partial'` 并在 UI 如实标注；不引入容器强依赖；**S1 仍先用最小受限执行器**、S2a 才做正式移植（§4.10.4 / M0-B） | ChatGPT：有条件接受降级 |
| 4 | 芯片知识库契约 §7 五问 | **阶段二** | 决定阶段二接口稳定性，**不阻塞 M0** | 先定实体模型与 Query Layer 最小集 | **按建议先定实体模型与 Query Layer 最小集，不批准契约定稿**；契约保持 v0.1 草案、按 `contractVersion` 版本化，阶段二定稿后锁定（§5 阶段二） | ChatGPT：暂不批准定稿（与建议一致，仅作参考） |
| 5 | 第一版 UI 是否含审批台 + 验证结果 | **M0** | 不含则铁律 3 界面上不可见 | 必须包含 | **必须包含审批台 + 验证结果**，与 §10-5、§5.1 一致，纳入 M0 验收 | ChatGPT：必须保留 |
| 6 | 是否确认"L0 不可后移" | **M0** | 若把 Verifier 排到后面，需重做数据模型与状态机 | 确认 S0 契约第一批 | **确认**：L0（`SuccessContract` / Verifier / 完成状态机 / RegressionSet）为 S0 第一批，不可后移、不得被排期挤掉（§5.0 / §5 S0 行 / R16） | — |
| 7 | **桌面端样式复用边界**（v0.6 新增） | 阶段一 | 用户建议"直接复用 DSH 样式"；需确认"样式层复用 / 组件层 Vue 自研 / 排除 `ui-brand-official`"这一边界 | 按 §4.15 执行，M0-C 验证 | **确认按 §4.15 执行**：样式层复用 DSH 纯 CSS / token、组件层 Vue3 自研、排除 `ui-brand-official`、M0-C 做 `var(--dsw-*)` 扫描；C6 已将 M0-C 移出 S1 范围，作为并行轨道不阻塞 S1 | 用户建议：直接复用 |

> **M0 前置条件状态**：`blocking: M0` 的 #1/#3/#5/#6 已全部裁决，§7 不再构成 M0 阻塞；#4/#7 已裁定方向（阶段二 / 阶段一，本就不阻塞 M0）；#2 已给开发期暂用名、最终名待定，属阶段一、不阻塞 M0；暂用名仅用于开发构建，正式发布前必须替换（R22）。
> **启动 M0 仍需**：本稿 C1–C6 全部闭合（已闭合）、§5 十项硬判据的可复现证据、M0-A1/A2/A3/B/C 小门禁。小门禁失败按 §8 登记并回到本节重新裁决（§5 注释）。
> **裁决变更规则**：任何裁决变更须由用户明示，记录在 §10 决策表与工作日志；文档、评审记录、外部评审意见均不得代答或静默改写。

---

## 8. 风险与未决台账
| # | 风险 | 触发信号 | 处理 |
|---|---|---|---|
| R1 | M0 任一硬判据不过 | PoC FAIL | 按 §0 回退，用户裁决 |
| R2 | Pi 版本升级破坏性变更 | 导出 API/事件名变化 | pin 精确版本，先跑 S0 回归 |
| R3 | `tool_call` 审批集成失败 | M0-5 FAIL | 退回"执行前拒绝 + 重新生成 Proposal"，禁止先写后审 |
| R4 | 无 WSL/容器 | 能力检测失败 | 容器本就可选；ACL 不可用时按 §7-3 已裁定的 (a) 降级并标注 |
| R5 | 知识库契约未定稿 | §7-4 已裁定方向（先定最小集）、契约仍为草案 | 接口版本化，阶段二定稿前不锁定 `contractVersion` |
| R6 | 压缩前后语义退化 | 抽检回归失败 | 用 Pi 内置，调阈值/hook |
| R7 | 外部可验证性被误当已实现 | 把哈希链当防篡改 | 按 §4.9 / §9.3 口径 |
| R8 | DSH 路线已投入成果处置 | worktree / 薄入口覆盖 | 归档留查，不删除 |
| R9 | Keil 仿真断言排期 | 阶段二静态+编译仍可能值错 | 列为阶段二后首个增强 |
| R10 | Pi 源码与 npm 包版本漂移 | HEAD 与 pin 不对应 | 以安装包 `.d.ts` 为准，回填 §4.13 |
| R11 | 排除内置写工具代价失控 | 编辑语义 / patch / 并发写缺陷 | 评估复用 `core/tools/`；系统提示词同步纳入回归 |
| R12 | 审批后 mutate 绕过审批 | `extensions.md:986` | 审批后禁 mutate；改参数则重新生成 Proposal |
| R13 | 旧 Session 用了新配置 | 未绑定 `revisionRef` | 创建 Session 时固定 Revision |
| R14 | Execution Replay 被误当第一版目标 | 要求"重新跑出同样结果" | 只承诺 Trace Replay |
| R15 | Windows ACL 移植失控 | FFI 失败 / SID 计算错 / `partial` 被当完整沙盒 | 只移植调用序列、pin commit、M0-B 先验证、UI 如实标注 |
| R16 | L0 被排期挤到后面 | "先把 DSH 那套跑起来，Verifier 以后补" | 按 §5.0 / §7-6（已确认 L0 为 S0 第一批）否决 |
| R17 | DSH 移植版本与合规 | 跟随上游升级 / 未保留 LICENSE / 误引入 Cordis | `vendor-provenance.md` 登记 + 依赖扫描 + 合规清单 |
| **R18** | **样式 token 缺失 / 品牌残留**（v0.6） | `var(--dsw-*)` 未定义、`ui-brand-official` 资源混入、官方文案/图标残留 | M0-C 完整性扫描 + 品牌排除清单 + `vendor-provenance.md` 登记 |
| **R19** | **S1 执行边界真空**（v0.6） | ACL 未完成却开放了任意 Shell | S1 强制最小受限执行器 + allowlist，不开放任意 Shell；退出判据改为受控编译/测试命令 |
| **R20** | **Proposal 流程歧义 / 重复审批**（v0.6） | propose 也弹审批、apply 未拦截、前置条件未校验 | 按 §4.10.2 唯一流程；`preconditionHash` 与 `expiresAt` 提前到 S1 |
| **R21** | **`productName` 薄入口无版本基线**（v0.7 / C2） | 误把其他本地工作区的未提交 overlay 当作移植来源；M0-A1 的品牌覆盖丢失 | 移植基线只取干净主工作区（`worktreeDiff = none`）；薄入口由本项目基于上游 `createElectronBuilderConfig()` 自行实现（§9.1 / M0-A1），不依赖任何未提交 diff |
| **R22** | **暂用名 `McuStudio Harness` 的消歧与商标风险**（2026-11-10 / §7-2） | 与现有外部软件 `mcustudio_desktop` 混淆；"Harness" 被误读为 DSH（DeepSeek Harness）衍生或官方背书；暂用名随 `:dir` / NSIS / EV 签名产物外流；定名后残留旧字符串 | ① §0.1 三处消歧 + provisional 标记；② 仅用于开发构建与 M0-A1/A2 内部验收，**不得对外发布、不得暗示官方关系**（§9.1）；③ 最终定名后全量替换 `productName` / 窗口标题 / 安装器多语言文案 / 图标 / 协议名并跑 M0-A 回归；④ 发布前完成商标检索 |

---

## 9. 非功能与合规
### 9.1 打包 / 签名 / 品牌合规
- 以 DSH 官方链路为基线裁剪（§4.14 / M0-A1~A3 分别验收）；自有品牌通过薄入口覆盖，不改上游源码逻辑；**（C2）移植基线为干净工作区的上游原样 `export default createElectronBuilderConfig()`，`productName` 覆盖由本项目在 M0-A1 自行实现，不引用任何本地未提交 diff；**当前取开发期暂用名 `McuStudio Harness`（§7-2，最终名待定）**；独立 Node 运行时随包（§4.11）；
- **样式资产合规（v0.6）**：DSH MIT（保留 `LICENSE` 与 `THIRD_PARTY_NOTICES.md`）、Montserrat **SIL OFL**（随附 `Montserrat-OFL.txt`）；**排除 `ui-brand-official`**；品牌名 / 鲸鱼插画 / logo / hero 装饰 / 安装器多语言文案 / 图标 / 协议名全部替换为自有资源；不得暗示官方背书；**暂用名 `McuStudio Harness` 中的 "Harness" 与 DSH（DeepSeek Harness）无关联，文案中不得并列出现或暗示衍生关系（R22）**；
- Pi MIT 同样保留版权声明与 notices；M0-A 之后做"裁剪链路 vs 完全自建"成本复核，写回 ADR。

### 9.2 凭据与隐私
API Key 进系统凭据存储；敏感字段"哈希 + 加密原文 / `payloadRef`"而非直接抹掉；原始快照加密；提供轨迹导出前审查。验收：含密钥的工具返回在导出文件中为哈希/引用、事件数不减少、经授权可还原原文。

### 9.3 外部可验证性（差异化预留）
事件 schema 含哈希链与结构化 `evidenceRef`；第一版只落地 Trace Replay + 意外损坏检测，防篡改留 v2 并如实标注。**DSH 侧直接书证**：`goal/README.zh.md:159`「没有独立评估器」、`tool-ralph/README.md:161`「完成由 worker 自报」；DSH 无事件级哈希链（只有 Zstd 帧校验和 + 结构准入）。这印证"三 harness 均缺外部可验证性"，也说明 §4.2a / §4.7 / §4.9 的差异化没有现成轮子、且不该后移。

### 9.4 成本与可观测
每次 Run 记 `inTok`/`outTok`/`cacheHit`/TTFT/elapsedMs；p95 与统计指标由 RegressionSet / 基准报告给出；单次门槛 `maxElapsedMs`/`maxTokens`/`maxCost`，超门槛判 `partial`/`failed`，不与成功率平均抵消。

### 9.5 其它（含最低验收）
- 单实例 / 多窗口：单实例锁 + 多窗口共享同一 Host（借鉴 DSH），验收为两窗口打开同一 Session 不产生双活跃 Run；
- 退出前任务查询（借鉴 DSH）：关闭时经 IPC 查询运行中 Run / 挂起审批，弹原生确认；与启动孤儿 Run 扫描配套；
- SQLite 与 JSONL 迁移：schema 版本 + 前向迁移 + 相邻升级器链（§4.5），旧日志逐字节不变；
- 离线与供应商：无网络明确报"不可用"；Windows 优先，macOS 后置；
- 启动恢复：孤儿 Run 扫描纳入启动流程，模拟崩溃后不出现幽灵 `done`。

---

## 10. 决策表（§7 已裁决项以裁决为准；不得代答）
| # | 决策 | 建议答案 |
|---|---|---|
| 1 | 路线反转是否确认 | **已批准**（§7-1，2026-11-10）：Pi SDK + 自研壳；评审稿 v0.3 路线章节作废 |
| 2 | 是否先做 M0 PoC | **必须**，十项 + M0-A1/A2/A3/B/C 小门禁；**v0.7 的 C1–C6 全部闭合后**再写 PoC（尤其 C1 / C4） |
| 3 | Host 进程形态 | 独立进程，Electron `utilityProcess`，写清 IPC 校验 |
| 4 | 轨迹存储 | `events.jsonl`（语义事件）+ `deltas.jsonl` + 索引；Host JSONL 为唯一对外真源 |
| 5 | 第一版 UI | 聊天 + Inspector + Diff + **审批台 + 验证结果** |
| 6 | 第一版 Agent 数 | 只做 1 个通用 Coding Agent；三场景仅轻量 PoC |
| 7 | 第一版是否做压缩 | 不做自研压缩，用 Pi 内置 |
| 8 | 品牌名 | **开发期暂用 `McuStudio Harness`**（用户 2026-11-10 指定，provisional）；**最终名待用户后续裁决**（§7-2，阶段一，不阻塞 M0）；消歧与商标风险见 R22；外部评审「另取品牌」为非裁决参考，未采纳 |
| 9 | 写操作实现 | 排除内置 `write/edit/bash`；`tool_call` 拦截；propose 不审批、apply 前挂起；S1 即含 `preconditionHash`/`expiresAt`/幂等 |
| 10 | 隔离方案 | **已裁定 (a)**（§7-3，2026-11-10）：Windows ACL 原生 + 弱降级兜底，接受 `partial` 并如实标注；**S1 先用最小受限执行器**、S2a 正式移植 |
| 11 | 完成判定触发 | `report_completion` + Verifier 挂 `agent_before_settle`；`agent_settled` 只喂 UI |
| 12 | 回放等级 | 第一版只承诺 Trace Replay（关键语义事件） |
| 13 | 配置版本 | Session 绑定 AgentRevision；第一版只存快照 + Hash |
| 14 | DSH 借鉴策略 | 三层：复用构建脚本与**样式资产** / 借鉴设计并移植独立实现 / DSH 也没有的自研；不引入 DSH 运行时 |
| 15 | 施工顺序 | 先按 DSH 成熟实现搭骨架、再补自研增强；**L0 第一批不可后移** |
| **16** | **桌面端样式**（v0.6） | **样式层直接复用 DSH，组件层 Vue 自研，排除 `ui-brand-official`**；M0-C 验证；**§7-7 已确认该边界**（2026-11-10），M0-C 按 C6 走并行轨道、不进 S1 |
| **17** | **对话/任务分层**（v0.6） | Session `mode: chat\|task`；chat 轻量完成，task 必须 Verifier，不得绕过 |
| **18** | **统计指标归属**（v0.6） | `Pass@k`/`Pass^k` 归 RegressionSet；单次 SuccessContract 只确定性验收；移除 `Best@k` |

---

## 11. 明确不做
- 多 Agent 编排 / 插件市场 / Pack 分发 / 云调度 / 后训练 / 语音机器人 / Workflow；
- 把 MCU 业务能力硬编码进通用层（必须走 Domain Pack）；
- 不自研 Agent Loop / Compaction / ResourceLoader；不自研压缩管线、不做子 Agent 隔离；
- **不引入 DSH 运行时 / Cordis 全家桶 / `dsh.profile` 体系 / DSH 客户端 React 组件与 `ui-brand-official`**；不用"先 DSH 宿主后迁移"；任何包不得 import `@deepseek-ai/*` 运行时依赖；
- **不把 L0 契约层后移**；
- 第一版不做 Execution Replay、不实现防篡改、不做完整版本管理、不强依赖 OS 容器；
- 不用"先写后审"替代 diff-before-write；不把 `tool_execution_start` / `agent_settled` 当干预点；第三方 Extension 不加载进 Host 进程；
- **S1 不开放任意 Shell 命令**（ACL 移植完成前用最小受限执行器）。

---

> 本稿状态：**已批准 / v0.7 收敛修订 + 2026-11-10 用户裁决落地**。§7 中 `blocking: M0` 的 #1/#3/#5/#6 已裁决、#4/#7 已裁定方向，本稿 C1–C6 已闭合，§5.0 的 L0 例外与 §4.15 样式边界已确认，**M0 前置裁决条件已满足**；仅 #2 已给开发期暂用名 `McuStudio Harness`、最终品牌名待用户后续裁决（阶段一，不阻塞 M0；R22 要求正式发布前替换）。进入 M0 仍须产出 §5 十项硬判据与 M0-A/B/C 小门禁的可复现证据。v0.1–v0.6 归档保留（**不原地改写**），其中关于 DSH 工作区状态、Cordis 数量与 ACL 文件清单的旧表述，以本稿 §4.14 及 `vendor-provenance.md` 为准。
