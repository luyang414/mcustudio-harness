# Agent Desktop：开发运行

## 开发运行

使用 Node.js 24 LTS 与 pnpm 11.1.3，Windows 桌面测试需要图形会话。依赖版本与补丁由锁文件管理，安装使用 `pnpm install --frozen-lockfile`。

```sh
pnpm install --frozen-lockfile
pnpm desktop:dsh:host
```

首次启动若 `~/.pi/agent/auth.json` 里还没有任何可用凭据，会话显示“未配置模型”，进入“设置 → 提供方”为某个 provider（如 Command Code Go、DeepSeek）保存 API Key 即可；密钥由 Pi 写入 `auth.json`，不回填、不落 renderer 快照。**默认模型按用户级记忆**：在会话模型菜单选择模型或推理等级时，Electron Main 把完整选择写入 `<home>/preferences.json` 的 `defaultModelSelection`（最近一次选择即默认，跨工作区共享）；会话自己的 v2 记录优先于全局默认。未显式指定 `MCU_SESSION_ID` 时，Main 按 `<home>/workspaces/<workspaceId>/config/sessions.json` 的 `updatedAt` 恢复最近更新的历史会话；新工作区或无索引时回落到 `desktop-session`。DSH renderer 会把会话选择持久化到 `dsh.sessions.current`；preload 仅在没有保存的选择时，用 Main 提供的初始工程历史会话初始化该键。工作区 `<stateRoot>/config/model.json` 作为兼容路由缓存：只在全局默认缺失或指向已无凭据的提供方时读取其路由，且不读取其中的 `reasoningEffort`；全局默认或该路由都没有可用凭据时，从 Pi 真实 provider 目录按偏好回退到已配置凭据的模型（优先 DeepSeek / Command Go 家的模型）。composer 的模型菜单可随时切换 provider/模型与推理等级。仍可用进程环境显式指定单模型（`MCU_MODEL_PROVIDER`/`MCU_MODEL_ID`/`MCU_MODEL_BASE_URL`/`MCU_MODEL_API_KEY`/`MCU_MODEL_API`）。可用 `MCU_WORKSPACE_ROOT` 指定初始工程。

Command Go 默认模型按文本能力配置。通过 `pnpm desktop:dsh:host` 启动自定义模型时，只有已确认支持图片的模型才设置 `MCU_MODEL_SUPPORTS_IMAGES=1`。

| 命令 | 用途 |
|---|---|
| `pnpm desktop:dsh:host` | 构建并启动 MCU Studio。默认打开 DSH 工作区，从左侧选择工程和会话，通过右侧「项目」与顶部「构建」操作。显式 `MCU_MODEL_*` 配置可覆盖默认模型。 |

| `pnpm desktop:dsh:dev` | 开发模式：初始构建后监视源码，渲染层与 DSH 变更自动刷新页面，Host 变更自动重启 Host，Main/preload 变更自动重启 Electron。 |
| `pnpm desktop:dsh:preview` | 构建并启动内存预览 |
| `pnpm desktop:dsh:build` | 从仓库内固定来源构建 DSH 前端 |
| `node vendor/dsh-frontend/build.mjs --verify` | 只核验来源清单与 hash |
| `pnpm --filter @agent-desktop/desktop start` | 启动已构建的 DSH 桌面。调试 chat/task 兼容工作台时传 `--compat-desktop`。 |
| `pnpm desktop:pack:win` | 构建未签名的 Windows x64 安装包，产物在 `dist/desktop/`；安装后从本地资产启动 DSH |

在 `.env` 中通过 `MCU_ACCOUNT_API_BASE` 设置账号和桌面资源共用的后台地址。桌面将 `/app-api/studio-assets/v1/catalog` 附加到该地址，并保留 `/stage-api` 等网关前缀。该地址支持 HTTP 和 HTTPS。使用 HTTP 时，可从配置的后台同源下载附件。本机联调时把后台绑定到 `127.0.0.1` 并启用 `studio-assets.local-catalog.enabled=true`，桌面可以从同源 HTTP 接口下载后台存储的本机测试 7z 或 ZIP。独立模板默认跳过审阅记录校验。配置 `MCU_REQUIRE_GENERATOR_REVIEW=1` 可启用，记录读取应用随附的 `knowledge-reviews.json`，开发时可用 `MCU_KNOWLEDGE_REVIEWS` 指定文件。

构建环境专用安装包时，在执行 `pnpm desktop:pack:win` 的进程环境中设置 `MCU_ACCOUNT_API_BASE`。打包脚本只将该公开地址写入随附配置。已安装桌面可在 `~/.mcustudio-harness/.env`（或 `MCUSTUDIO_HOME` 下的 `.env`）中覆盖该地址，修改后重启应用。

`pnpm desktop:dsh:dev` 只用于本地开发，首次运行先完成 TypeScript 与 DSH 前端构建。之后 `apps/desktop/renderer/src`、`vendor/dsh-frontend/source` 与注入 DSH 的 `apps/desktop/src` 契约文件变更会重建 DSH 并刷新页面；`packages/*/src`、`apps/agent-host/src` 变更重编译后重启 Host，忙碌时跳过；Main 直接引用的 Host 模块和 `apps/desktop/src`（Main/preload）变更重编译 preload 并重启 Electron。开发进程通过 `MCU_DSH_DEV=1` 让 Main 按请求重读 `routes.json`，因此重建改变资源文件名后刷新仍能加载；打包版本继续使用启动时的路由快照。修改 `vendor/dsh-frontend` 来源后仍需先同步 `manifest.json` 的 hash。

桌面 Host 包随附 embeddedskills 全部运行资源和脚本。独立脚本使用本机可解析的 Python 3.10+，原生编译器、探针或通信依赖按所用 Skill 安装。IAR 托管绑定支持 `MCU_BUILD_IAR` 指定本机 IarBuild 路径，也搜索 `IAR_ROOT` 和 `EWARM_ROOT` 所指安装目录。 [技能目录与执行](subsystems/runtime-pi.md#技能目录)
| `pnpm knowledge:view:verify -- --pack <知识包目录> --part <料号> --package <封装> [--instance USART1] [--clock <clock.values.json>]` | 纯读取知识包并输出三视图体检；不执行 `query.cjs` |
| `pnpm evaluate:system-prompt` | 输出逐变体 content hash、token 估算与 7 类评估任务覆盖到 `.cache/prompt-eval/latest.json`；`-- --baseline <report.json>` 对比改动 |

打包和 CDP 验收使用 `%TEMP%/mcustudio-runs-v1` 下的独立暂存目录，正常结束时回收本轮副本。下次运行会检查满 24 小时的残留，在记录的进程已退出后回收。打包失败时可用 `MCU_KEEP_PACK_STAGE=1` 暂留现场供排查。通过 `MCU_PACK_STORE_DIR` 指定的外部依赖目录由调用方管理。

### 嵌入式工具环境

通过 pnpm desktop:dsh:host 启动的会话使用内置 embeddedskills。安装 Python 3.10+ 和所用工具链。有多套 Python 时用 MCU_PYTHON 指定解释器绝对路径。可从工作区会话要求「检查本机嵌入式工具环境」，运行 workflow diagnose 查看解释器、可发现的 Python 依赖与本机程序路径。工具路径按用户工具配置和工程 `mcustudio.json` 的 `tools`、环境变量、`PATH`、Windows 注册表、常见安装目录解析；Keil 支持 `MCU_UV4`、`KEIL_ROOT`、`KEIL_PATH`，IAR 支持 `MCU_BUILD_IAR`、`IAR_ROOT`、`EWARM_ROOT`。找不到时停止并要求用户提供完整路径，发现过程不递归扫描整个磁盘。

需要长期保存或覆盖便携版 Keil、IAR 或探针工具路径时，按 [Workflow 配置示例](../apps/agent-host/resources/embeddedskills/firmware-workflow/config.example.json) 在 Electron 的用户数据目录中保存 embeddedskills/tools.json；单个工程可用 `workflow.py tool --name <工具名> --path <完整路径>` 登记到工程根 `mcustudio.json` 的 `tools` 段。`tools` 是本机路径，不应提交到共享仓库；换机后重新登记。诊断读取这些配置，并将核对出的路径传到具体工具；Keil 构建脚本也会直接读取工程 `tools`、环境变量、注册表和默认安装目录。

嵌入式 Skills 的硬件闭环先跑 `pnpm test:hil:usart -- --project all`（不接模型，直接执行 Keil/pyOCD/GDB/serial 脚本），再跑 `pnpm test:cdp:embeddedskills -- --project all`（真实模型 + CDP 会话 + 同一工作区的独立复核）。默认使用 OpenCode Go 的 `hy4-flash-free`（`high` 推理，走 Go 凭据、费用为 0）；`--model go|beam|hy4|free` 可切换 `deepseek-v4.1-flash`、`beam-free`、`hy4-flash-free` 或 OpenCode Zen 的 `deepseek-v4.1-flash-free`。加 `--discovery` 时不预写项目配置、不在 prompt 中给 COM/探针/Pack，用正常开发口吻让模型自行发现环境；默认隐藏窗口运行（`MCU_DESKTOP_HIDDEN=1`），需要观察界面时设 `MCU_DESKTOP_HIDDEN=0`。默认 SDK 为 `D:/Data/PY32F072_Firmware_V1.1.4`，可用 `MCU_USART_SDK`、`MCU_USART_PACK`、`MCU_USART_PROBE`、`MCU_USART_COM`、`MCU_PYTHON` 覆盖；脚本在临时 SDK 镜像中构建，不修改原始工程。真实模型和硬件烧录仅在用户明确要求后运行。

兼容桌面通过 `MCU_SESSION_MODE=coding|chat|task` 选择模式，真实工程使用 `MCU_WORKSPACE_ROOT`，task 另需 `MCU_CONTRACT_PATH`。通用模型配置为 `MCU_MODEL_PROVIDER`、`MCU_MODEL_ID`、`MCU_MODEL_BASE_URL`、`MCU_MODEL_API_KEY`、`MCU_MODEL_API`；自定义接口应显式指定 API。可选 `MCU_SESSION_ID` / `MCU_RUN_ID` / `MCU_COMMAND_ALLOWLIST` / `MCU_SANDBOX_MODE` / `MCU_TASK_PROMPT`。Host 由 Main 通过绝对路径 `MCU_STATE_ROOT` 指向 `<home>/workspaces/<workspaceId>`；独立 Host/脚本未注入时从 `MCUSTUDIO_HOME` 派生，也可显式指定单工程状态根。状态根自身不能是 junction/symlink。MCP 使用 `MCU_MCP_CONFIG`；Coding 模式缺省为 `<stateRoot>/mcp.json`（文件不存在视为未配置），其中 stateRoot 为 `<home>/workspaces/<workspaceId>`。文件里的 `trusted` 字段不作为授权；只有用户级 `<home>/mcp-trust.json` 中按工作区、服务器 id 与配置哈希匹配的 grant 才会启动。

Coding 的 `find_files`/`search_files` 使用受控 `rg`；`MCU_RG_PATH` 可指定绝对可执行路径，未设置时从 Host PATH 解析，缺失时工具返回 `unavailable` 而不是成功空结果。工作区状态在 `<home>/workspaces/<workspaceId>/`；旧 `<workspace>/.mcu-desktop` 不自动导入，目录保留但新应用不读写。消息由 Pi 会话文件持久化；权限按会话记录在用户级 `<home>/permission-grants.json`；stateRoot 的 `config/coding-capabilities.json` 只保存目标与计划模式，其中的 `permissionMode` 会被忽略。新会话默认权限在 `<home>/preferences.json` 的 `defaultPermissionMode`（Main 是唯一写入者，Host 只读）；语言、主题、字号/字体与 Enter 行为同样存于该 `preferences.json`，由设置页写入并即时生效。**提供方（provider）设置改用 Pi 原生目录**：凭据写入 `getAgentDir()/auth.json`（经 Pi `ModelRuntime.login`，密钥不进入 renderer 快照或日志），自定义 OpenAI 兼容服务器写入 `getAgentDir()/models.json`（`providers.<id>`），列表只暴露 `hasKey` 布尔、不回读明文；`getAgentDir()` 默认 `~/.pi/agent`，可用 `MCU_PI_AGENT_DIR` 覆盖。提供方状态读取用与会话 binding 分离的只读 `ModelRuntime`（`refreshOnCreate:false`），避免每次 UI 读取新建或发起网络。Pi 会话 ID 属于工作区；DSH 适配层用工作区 ID 与 Pi 会话 ID 共同标识界面会话，避免不同工程中已有的 `desktop-session` 共用消息、标题或草稿缓存。Host 调用仍使用原 ID，既有历史无需迁移。侧栏列出所有已登记工作区的会话摘要并保持工作区顺序；切换只改变活动会话，点击其他工程的历史会先切换 Host。名称取自 Host 索引，时间与空白状态复用 Pi 的只读摘要；旧格式索引可读取，未知时间留空。DSH 无目标的新建请求由 Host 的 `createSession(reuseInitial)` 入口领取本次启动空白，且只领取一次；常规新建不再从列表挑空白，恢复已选空白才显式指定目标。新会话默认预设来自 `<home>/preferences.json` 的 `defaultAgentPreset`（Main 写、Host 读），未设置时取 `mcu`；设置页可在 `standard`/`mcu` 间切换并查看组合。首轮受理后锁定。预设随索引恢复，索引缺失时从目标会话 Pi 日志的 `desktop.agent-preset` 记录确认；无法确认、存在无法映射的会话或索引损坏时不覆盖原文件并明确报错。见 [Agent 预设](subsystems/agent-presets.md)。

Coding 桌面提交以 Pi 会话 ID 和 `requestId` 绑定原提交正文、附件回执与投递方式。Host 先将受理记录与有界资产写入 `<stateRoot>/submissions/`，再投递；用 Pi 用户条目内的提交标记对账，标记不发送给模型。前端凭同一个 ID 清除对应回显；同 ID 重试只确认原受理，异内容拒绝，同文不同 ID 各自处理。只有不支持回执协议的旧 Host 才按文本对齐兼容回显。兼容 `desktop:prompt` 入口保持原有 `text / attachments` 参数，不生成也不透传 `requestId`：兼容界面尚无实际生成与复用 ID 的调用方，DSH 主链的幂等已足够；此前为该入口扩展幂等曾导致附件丢失，已撤回。

忙时排队由 Host 在下一轮投递完整输入，消费前重验附件；资产失效、损坏或重启后无法对账时显示待处理项，确认绑定恢复版本，不自动重投或降级成纯文本。附件资产 15 分钟后不可再投递；纯文本正文随回执保留 7 天，恢复项仍能提供原文。每会话最多 16 条未处理提交、1024 条回执；已处理回执保留 7 天。`MCU_CODING_ATTACHMENT_QUEUE=0` 停用忙时附件排队。运行中的纯文本插话仍使用 Pi steering；带附件的插话明确拒绝（`attachment-steer-unavailable`，草稿保留），排队发送则作为下一轮的 durable 队列项交付完整输入并在消费前重验；状态由现有 mode、错误码与真实队列投影表达，未新增 `delivery` 字段（原版 `Session.prompt` 不消费它，新增字段未形成用户收益，已简化撤回）。不会静默把插话改成交付到下一轮。未投递的 Host 排队项可编辑、删除和改为插话，已交给 Pi 的插话不可逐条修改；旧队列仍保留兼容重建流程（见 vendor-provenance THINKRAIL-002）。

权限选择立即持久化到当前会话；运行中降权会取消当前轮次并撤销待审批动作，运行中升权不会扩大当前轮次权限；空闲切换立即重建会话应用新工具集。工作区替换期间屏蔽旧 Host 通知，待新 Host 就绪后统一发布视图。注入式工作区依赖由 pnpm 硬链安装，变更源码后重新构建再启动。

**设置分区（借鉴 ThinkRail，见 vendor-provenance THINKRAIL-003/004/005/006）**：设置按模块拆分为「模型设置」「会话」「终端」「环境」「Prompt 模板」「MCP 服务器」「通知」「数据与存储」八个独立分区，导航按 Agent / 界面 / 系统 三组展示并给每个分区独立图标，不再把所有能力挤在一个「本地设置」页；主题、字体、语言和 Enter 行为继续由 DSH 通用设置提供，不重复产品设置页。所有产品设置页复用 DSH 通用设置的 SettingsRow 节奏（标题/说明在左、36px 输入/选择控件在右、操作按钮使用 28px 紧凑规格、整行 hairline 分隔），表单使用 DSH Button、SegmentedControl、Switch 等 primitives，不另造视觉层级。通知写入 `uiNotifications`；renderer 按当前活动会话的最终 `settlement` 发送本轮通知，区分正常结束、失败、截断和取消；同轮不重复通知，旧快照仅报告会话结束。新增 `pending` 审批仍单独通知；renderer 只把事件发给 Main；Main 以 Electron 原生 `Notification` 展示，窗口在前台时抑制，点击通知恢复并聚焦窗口，开发与打包共用 `app.setAppUserModelId('cn.mcustudio.harness')`。通知只覆盖当前活动会话，不提供跨会话通知中心。模型配置方式见[桌面渲染适配](subsystems/desktop-renderer.md#模型高级配置)。模型可见性列表来自 `providers.modelCatalog`，隐藏集合写入 `<home>/preferences.json` 的 `uiModels.hidden`，只影响选择器目录，当前模型始终保留；「刷新模型目录」调用 `providers.refreshModelCatalog`，由 Pi `ModelRuntime.refresh` 强制拉取提供方最新目录，单个 provider 失败按 id 汇总，超时保留原目录；输入框大小写入 `uiChat.composerSize`，通过 `--dsh-composer-text-max-height` 立即应用；终端偏好写入 `uiTerminal.shell` / `scrollbackLines`，Main 在创建 PTY 时按 `auto → cmd → powershell → pwsh` 探测默认 shell 并设置 xterm 回滚；环境分组写入 `uiEnvironment.agentDir`，重启 Host 后由 Main 以 `MCU_PI_AGENT_DIR` 注入，模型凭据、models.json、全局 Prompt 模板与提供方设置共用该目录。MCP 管理为 `<stateRoot>/mcp.json`（`{servers:[...]}`，仅 stdio；`MCU_MCP_CONFIG` 可覆盖为绝对单文件）：Main 是唯一写入者，Host 启动时经 `MCU_MCP_CONFIG` 读取；保存/删除后需重启 Host 生效。信任需在设置页确认后写入用户级 `mcp-trust.json`（绑定工作区、服务器 id 与配置哈希），未授权服务器不启动。Prompt 模板由 Main 管理全局 Pi `prompts/` 与项目 `.pi/prompts/` 的 Markdown 文件，DSH `commands/list` 暴露模板名；执行时原文交给 Host，由 Pi 在进入模型前展开参数，Coding 会话启用 Pi prompt templates。「数据与存储」显示 `<home>`、分类占用和分区占用；清理缓存只删除 `cache/`；工作区数据列表包含未分组的工作区。删除数据时保留登记，清理会话状态、权限、信任、知识绑定与输入框草稿。草稿从 Chromium localStorage 读取并随备份迁移。导入先校验归档，再独占停机并等待 Host 退出，导入/重置前自动备份到 `backups/`；备份排除凭据、密钥、缓存、日志和备份自身，导入后需重新确认执行授权。导入或重置完成后需重启应用。重置会清理失败导入或删除留下的临时恢复目录。

目标和计划状态按 Pi 会话 ID 存于 `<stateRoot>/config/coding-capabilities.json`；包括尚无消息的会话，重开一律解除目标自动续跑。目标变更绑定当前实例、工作区、会话与 revision；默认最多 50 轮，可设置 1–1000 轮，达到上限转受阻。暂停只解除自动续跑，当前模型或工具轮次继续；暂停后可立即编辑、恢复或清除，无需额外点击停止。恢复重新启用当前 Pi 轮次的自动续跑，不复制正在运行的请求。状态先持久化，工具集在当前轮次结束后刷新；`update_goal` 绑定每次模型请求实际获得的目标版本，变更前的回复不能完成新版本，后续请求可完成当前目标。原版 GoalBar 读取投影与 `goal/activation-changed`。自动续跑通过 Pi 公开 `agent_before_settle` 边界追加隐藏上下文，不另建循环；动态目标约束在原 ResourceLoader 系统提示后追加。`update_goal` 只记录模型报告，兼容 task 的 Verifier 完成语义不变。

原 `/plan` 切换仅在会话空闲时应用。只读和计划均排除文件写入、命令、目标写状态与 MCP 工具；计划可用受控的读取、检索、答问和 `exit_plan_mode`。后者要求以一级 Markdown 标题开头，最长 65,536 字符；完整 JSON 参数保存在 Pi 历史。超过 journal 预览预算的计划可从聊天或轨迹的「查看完整内容」按页读取原始参数；原计划卡仍受预览预算限制。提交不自动开放写入，用户通过原计划 chip 或 `/plan off` 退出。目标/计划重建工具集时保留已展示 Diff 与撤回备份。

原版日志下载接固定 preload IPC 与系统保存对话框，保存取消关闭弹窗；导出只包含当前会话的 `session.jsonl`、`conversation.md` 和公开 `session.json`，会话摘要过滤为当前会话，原始日志最多 32 MiB。Markdown 附件仅列名称，不打包文件本体；不遍历工作区或导出配置和凭据存储。上下文在异步读取与对话框后重校验；不开放任意网络下载。Markdown 复制沿用 256 Ki 字符的固定剪贴板写入上限，超限明确失败。

启动和退出诊断独立保存在 `<home>/logs/desktop-lifecycle.jsonl`。记录主进程启动/退出、关窗与退出确认、Host PID 与退出码、渲染进程退出原因，以及目标操作的受理边界；异常只记类型、代码和调用位置，不记错误正文、目标内容、消息、参数或凭据。同步写入便于追查窗口突然消失，超过 512 KiB 轮换到 `desktop-lifecycle.previous.jsonl`，只保留两份；日志写入失败不影响应用。`dsh-lifecycle.spec.ts` 覆盖重开历史后恢复暂停目标、Host 异常退出及渲染崩溃的分类证据，不能据此宣称已复现任意真实环境闪退。

## 子智能体灰度对照

`MCU_CODING_SUBAGENTS=1` 为 Coding Host 显式启用只读委派，默认关闭；`MCU_CODING_SUBAGENTS_MAX_CONCURRENT=1|2` 控制父会话并发。范围见[产品要求](product.md#子智能体受控首版)，工具、报告和统计口径见[运行时契约](subsystems/runtime-pi.md#只读子智能体)。

真实模型对照必须由用户授权后显式运行，使用 OpenCode Go / DeepSeek V4.1 Flash，推理档固定为 `high`；凭据从 `~/.pi/agent/auth.json` 的 `opencode-go` 项运行时读取，不打印、不写入结果。下列脚本仅启动无界面的 Coding Host，在新建合成工程中以只读权限运行，不执行工程命令，不启动 Electron，不使用真实工程内容。

```sh
pnpm exec tsx scripts/evaluate-coding-subagents.ts --repetitions 3
pnpm exec tsx scripts/summarize-subagent-evaluation.ts <结果目录>
pnpm exec tsx scripts/evaluate-coding-subagents.ts --mode roles
```

可用 `--output <新目录>`、`--tasks "simple,trace-ingest"` 限定样本；任务 ID 从 `scripts/lib/subagent-evaluation-fixture.ts` 读取。`--provider` 可选已配置的同路由 provider 别名，`--agent-dir <Pi用户目录>` 只改变模型凭据读取位置，提示模板和偏好仍隔离。每次运行使用全新项目和会话，拒绝覆盖同名样本；单样本 120 秒后取消，连续两次未完成则停止。默认任务与重复数对应 60 次真实模型运行，会产生 API 用量；基线/候选按任务交错，每轮交换先后顺序。

结果默认保存在被 Git 忽略的本地评估目录，包含输入指纹、Harness 源码哈希、固定条件、每次报告、子报告及父/子/合计统计。缓存由提供方管理，未强制冷缓存；价目未知时不输出费用。汇总先校验相同条件和配对次数，再给出各任务的最小值、中位数、最大值；任一用量不完整时不生成该组完整 token 汇总。`qualityGate: not-evaluated` 和机械事实命中不能冒充质量通过，需另行对照源码核查结论、引用、未确认项、虚构实测与委派合理性。`--mode roles` 单独检查三个角色、两个 scout 同步提交、reviewer 缺 diff 返回、父取消和子提供方故障，默认每项一次，仅运行候选；故障项由运行器注入子请求错误，父模型仍是真实提供方，明确记录 `injectedChildError`；取消项在子会话运行后取消父轮次，缺失的中断用量保持未知。它们是显式委派的能力与生命周期检查，不与自主委派收益混算。小型合成工程不能证明真实复杂工程的生产力收益。
