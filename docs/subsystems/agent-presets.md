# Agent 预设

本页定义 Coding 会话的 Agent 预设选择、组合边界和失败语义；实施计划见[阶段 1 计划](../superpowers/plans/2026-11-28-agent-preset-framework-plan.md)，权限与执行边界见[安全](../security.md#安全)。

## 范围

Agent 预设是**会话级固定组合**，只决定系统提示词、随附工具、随附 Skill 根和上下文能力。权限档位、模型、MCP 信任、项目资源授权和凭据仍由现有独立机制管理，预设不能授予或提升这些能力。

首版注册三个预设：

| 预设 | 用途 | 组合 |
|---|---|---|
| `standard` | 通用 Coding | 通用提示词、通用文件/搜索/命令/计划/目标/后台任务工具；不追加随附嵌入式 Skill、项目知识库查询/取证、外设编辑或 MCU 证据 |
| `mcu` | MCU 固件开发 | 当前 MCU 提示词、embeddedskills、[项目知识库](knowledge-skills.md)、MCU 证据和烧录前构建门禁 |
| `knowledge` | 厂商知识制作 | 厂商制作提示词和 `produce-mcu-knowledge` Skill。系列解析、复核和打包使用仓内工具。 |

`template` 只为后续模式保留身份，不进入可选名册，也不参与组合。安装默认预设为 `mcu`；用户可在设置页将 `standard`、`mcu` 或 `knowledge` 设为新会话默认，偏好存于用户级 `preferences.json`，Host 只读。名册中恰好一项标记为默认。

## 选择与生命周期

- 预设按会话保存在 `stateRoot/config/sessions.json`；旧记录缺少字段时解析为 `mcu`。
- 新会话未指定预设时使用用户设置的新会话默认预设；未设置或不可用时回落 `mcu`。启动空白也按该默认组合。
- 空白会话可通过新会话选择器切换；会话头标签只显示当前预设，不提供切换。
- 首轮正式受理后预设锁定，后续更换返回 `agent-preset/locked`。送达未知、待投递回执和预设重建期间同样暂停切换。
- 重启后按索引中的已提交预设恢复；fork 继承源会话预设。
- 已保存预设未知、非法或不可用时，会话行保留原值并报告不可用；不能静默改成 `mcu`。非字符串原值（包括显式 `null`）同样保留。
- 无目标的新建请求由 Host 的 `createSession(reuseInitial)` 入口处理：只有本次启动准备、尚未交付且预设匹配的首个空白可被领取一次；领取后投影不再标记可复用。其余请求创建新会话，已保存空白必须显式指定目标打开。
- DSH 常规新建不再从会话列表挑空白作为目标；只有恢复用户已选空白时携带目标 `sessionId`。
- 索引缺失时，Host 从目标会话 Pi 日志的 `desktop.agent-preset` 记录确认原预设并恢复；没有可确认记录、存在无法映射的其他会话或该状态根曾运行过预设版本时，停止恢复并保留会话数据。索引损坏时桌面仍以默认会话启动 Host，由 Host 报告 `session-index-invalid`。

DSH 注册新会话的 `conversation.hero.agentPreset` chip、会话头的 `conversation.session.header.actions` 标签和 `settings.section` 的内置预设设置页；设置页可查看组合并设置新会话默认。Creator、自定义预设和插件作者菜单不注册。

## 提交顺序

首轮提交和预设变更共享 Host 提交门：

1. 首轮入口先取得提交门，再写入受理回执；只有实际交给 Pi 前才标记投递尝试。Git 基线和 Pi 首条用户消息提交前不判定为正式受理，确认未投递的准备阶段取消会丢弃该回执、保留可重试附件并恢复预设可选；尝试记录写入失败不会发布 running/activeTurnId，也不消耗启动空白领取资格。
2. 已受理的排队项在投递标记失败时保留正文并标记为 `not-restored`，不删除持久回执；重开会话仍可看到恢复项。
3. 预设变更持门重新校验 ready、空闲、空白、无 compact/refresh/finalizing、无待投递回执和目标预设可用性；打开目标后使用目标自己的回执日志再次校验。
4. 重建成功后原子写入索引，再发布新预设和 ready 快照；候选组合不早于索引提交对外可见。
5. 重建或写盘失败时清理候选组合，恢复原模型绑定、MCP/工具初始化和原组合；只有取得可用会话句柄后才发布 ready。打开指定目标失败也恢复原活动会话和原失败原因。
6. 首轮已正式受理、送达未知或运行中时不更换预设；同会话重建和跨会话失败回滚都保留原会话已暂存的附件与回执。
7. DSH 发送等待同一 Host、工程和会话下已提交的目标预设；发送准备期间（包括会话引用解析）新发起的预设选择也必须在交给 Host 前完成确认。等待中的发送在选择失败时保留草稿，失败结果不缓存，后续显式发送按当前已提交预设继续。确认提交绑定选择发起时的 Host 实例、工程和会话，替换 Host 的快照不能确认旧选择。
8. 当前活动预设不可用时，Host 仍允许通过指定会话入口切换到健康成员，并完成常规 MCP/工具初始化。

## 失败语义

| 场景 | 结果 |
|---|---|
| 显式请求未知或非法预设 | `agent-preset/not-found` / `agent-preset/invalid`，保持当前状态 |
| 指定会话保存的预设未知、非法或不可用 | `agent-preset/unavailable`，保留会话行；恢复入口不删除预设参数重试 |
| 首轮已正式受理 | `agent-preset/locked` |
| 首轮准备中、待投递、目标回执未恢复或 Host 正在重建 | 等待并重验，或返回忙；不产生混合组合 |
| 重建、目标打开或模型绑定失败 | 恢复原模型绑定、MCP/工具初始化、原组合和可发送会话后返回原因；恢复失败时保留原 `agent-preset-unavailable` 以便继续选择健康成员 |
| 当前活动预设不可用 | 启动报告 `agent-preset-unavailable`，仍允许打开同工程健康成员 |
| 索引含重复会话 ID | 启动失败并报告 `session-index-invalid`，保留原文件字节 |
| 索引缺失且无法确认原预设 | 启动失败并保留会话数据，等待恢复索引 |
| 索引不可读或 JSON 损坏 | 启动失败并显示原因；不构造默认会话、不重写原文件；修复后重启 |

## 资源与安全

- `standard` 不追加应用随附的 embeddedskills、工具配置目录、知识 Skill 或 MCU 只读根；用户级和已授权项目级 Skill 仍按 Pi 与现有授权加载。
- `mcu` 保留当前 embeddedskills、项目知识库查询/取证和 MCU 证据；知识资源缺失时沿用现有不可用提示，受控外设写入已停止交付。
- `knowledge` 从已登记摘要的 `.agents/skills/produce-mcu-knowledge/SKILL.md` 加载仓内工作流。文件缺失或摘要变更时提示恢复已授权版本或重新登记。尚无该文件授权记录的仓使用 `resources/vendor-skills` 兼容版。同名用户 Skill 无法覆盖两种来源。其他授权 Skill 保持项目优先。不追加 embeddedskills、知识查询或 MCU 工程工具。
- 新建厂商仓复制固定快照中的根 `AGENTS.md`、`CLAUDE.md` 和制作 Skill。建仓时在用户数据目录登记可编辑的根规则与制作 Skill 的摘要。`CLAUDE.md` 供 Claude Code 读取同一套规则。
- 系列知识包制作和厂商工程模板制作都经 `produce-mcu-knowledge` 路由。首次制作从厂商工作区读取 `docs/vendor-production.md`，工程模板通过仓内生成器和普通 Coding 工具验证。
- 烧录前构建门禁是 Host 共享执行策略，各预设使用同一判据；预设不能关闭它。
- 自定义预设、YAML/插件执行和 DSH Creator 等价能力不在当前范围。

## 验证

- Prompt、工具和 Skill 组合：`apps/agent-host/tests/agent-presets.test.ts`、`coding-system-prompt.test.ts`、`coding-agent-presets.test.ts`（同一 Host 内的 Skill 搜索、读取和原地刷新，以及 `knowledge` 的仓内制作 Skill、摘要失效与内置兼容分支）。
- 会话持久化、fork、索引损坏、缺失索引恢复和原值保留：`coding-session-catalog.test.ts`、`coding-agent-presets.test.ts`；桌面启动选择 `apps/desktop/tests/session-start.test.ts`。
- 启动空白一次性领取、目标回执、模型绑定回滚、投递标记失败、排队项保留、取消后的附件重试和健康成员恢复：`coding-agent-presets.test.ts`、`coding-mcp.test.ts`。
- 历史投影：`coding-session-queries.test.ts`（按目标预设分页读取）、`coding-snapshot-projection.test.ts`。
- 桌面设置、默认值、帮助文案、chip/会话头与新建会话：`apps/desktop/e2e/dsh-agent-presets.spec.ts`（真窗口用例，仅在用户明确要求时运行）。
- DSH transport：`apps/desktop/renderer/tests/desktop-actions.test.ts`（Host 新建入口、选择/发送等待、引用解析期间选择、失败后重试、Host 替换、不可用目标）。
- 构建：`pnpm desktop:dsh:build`、`pnpm verify:vendor`、`pnpm verify:docs`。
