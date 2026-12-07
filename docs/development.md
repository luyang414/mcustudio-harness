# McuStudio Harness：开发运行

## 开发运行

使用 Node.js 24.23.0 与 pnpm 12.26.0，Windows 桌面测试需要图形会话。依赖版本与补丁由锁文件管理，安装使用 `pnpm install --frozen-lockfile`。

```sh
pnpm install --frozen-lockfile
pnpm desktop:dsh:host
```

首次启动若没有可用模型，在「设置 → 提供方」为所选提供方配置 API Key。需要覆盖上下文容量等能力时使用[模型设置](subsystems/desktop-renderer.md#模型高级配置)。可用 `MCU_WORKSPACE_ROOT` 指定初始工程、`MCU_SESSION_ID` 指定初始会话。会话恢复见[桌面壳](subsystems/desktop-shell.md#host-与工作区)。

会话保存的模型选择可随历史恢复。Host 解析默认路由依次检查 `MCU_MODEL_*`、显式 Host 配置和用户默认选择。只有用户默认缺失时才读取旧工作区的 `<stateRoot>/config/model.json`，且只读取路由。路由缺失或绑定时发现凭据失效，则从 Pi 目录选择可用模型。保存默认选择和凭据的规则见[安全](security.md#凭据与私有数据)。

通过 `pnpm desktop:dsh:host` 启动自定义模型时，只有已确认支持图片的模型才设置 `MCU_MODEL_SUPPORTS_IMAGES=1`。

| 命令 | 用途 |
|---|---|
| `pnpm desktop:dsh:host` | 构建并启动 MCU Studio。从左侧选择工程和会话，通过右侧「项目」查看工程信息，在会话里请助手编译。 |
| `pnpm desktop:dsh:dev` | 本地开发模式。完成初始构建后，按变更文件重建 DSH、重启 Host 或重启 Electron。 |
| `pnpm desktop:dsh:preview` | 构建并启动内存预览 |
| `pnpm desktop:dsh:build` | 从仓库内固定来源构建 DSH 前端 |
| `node vendor/dsh-frontend/build.mjs --verify` | 只核验来源清单与 hash |
| `pnpm verify:electron-runtime` | 断言 Electron 45.6.1 / Node 24.23.0 并加载 node-pty、koffi |
| `pnpm --filter @mcustudio/desktop start` | 启动已构建的 DSH 桌面。调试 chat/task 兼容工作台时传 `--compat-desktop`。 |
| `pnpm desktop:pack:win` | 在 `dist/desktop/` 生成未签名的 Windows x64 安装包。安装向导默认选当前用户，可更改安装目录。安装后从本地资产启动 DSH |
| `pnpm knowledge:view:verify -- --pack <知识包目录> --part <料号> --package <封装> [--instance USART1] [--clock <clock.values.json>]` | 纯读取知识包并输出三视图体检；不执行 `query.cjs` |
| `pnpm evaluate:system-prompt` | 输出逐变体 content hash、token 估算与 7 类评估任务覆盖到 `.cache/prompt-eval/latest.json`；`-- --baseline <report.json>` 对比改动 |

在 `.env` 中通过 `MCU_ACCOUNT_API_BASE` 设置账号和桌面资源共用的后台地址。桌面将 `/app-api/studio-assets/v1/catalog` 附加到该地址，并保留 `/stage-api` 等网关前缀。该地址支持 HTTP 和 HTTPS。使用 HTTP 时，可从配置的后台同源下载附件。本机联调时把后台绑定到 `127.0.0.1` 并启用 `studio-assets.local-catalog.enabled=true`，桌面可以从同源 HTTP 接口下载后台存储的本机测试 7z 或 ZIP。独立模板默认跳过审阅记录校验。配置 `MCU_REQUIRE_GENERATOR_REVIEW=1` 可启用，记录读取应用随附的 `knowledge-reviews.json`，开发时可用 `MCU_KNOWLEDGE_REVIEWS` 指定文件。

`pnpm desktop:pack:win` 仅从仓库根 `.env` 读取 `MCU_ACCOUNT_API_BASE`。打包脚本只将该公开地址写入产物的 `resources/.env` 并核对文件内容。未配置地址时打包失败。已安装桌面可在 `~/.mcustudio-harness/.env`（或 `MCUSTUDIO_HOME` 下的 `.env`）中覆盖该地址，修改后重启应用。

DSH 构建在 `dist/dsh/` 下沿用上游目录结构，Web 输出到 `apps/web/dist/`，客户端模块输出到各自包的 `lib/`。本地桌面路由和资源放在 `dist/dsh/desktop/`，打包时复制到安装资源目录 `resources/dsh-desktop/`。上游对照快照与预览用户数据保存在 `.cache/dsh-reference/`。

`pnpm desktop:dsh:dev` 首次运行会构建 TypeScript 与 DSH。之后，renderer 和 DSH 源码变更会重建 DSH 并刷新页面。Main/preload、Main 直接引用的 Host 模块、`packages/board` 和 `packages/workspace-fs` 源码变更会重建 preload 并重启 Electron。`packages/desktop-protocol` 和注入 DSH 的 Main 契约文件变更还会重建 DSH。其余 Host 与工作区包源码变更在编译后请求重启 Host，忙碌时跳过。文件分类以[开发监听脚本](../scripts/desktop-dsh-dev.mjs)为准。

开发进程将刷新与 Host 重启信号写到 `.cache/dsh-dev/`，通过 `MCU_DSH_DEV=1` 让 Main 按请求重读 `routes.json`，重建改变资源文件名后仍能刷新。打包版本使用启动时的路由快照。修改 `vendor/dsh-frontend` 来源后先同步 `manifest.json` 的 hash；当前基线为 DSH `0.2.2-rc.5`（`9c2670d3bce5275e0d1610272958121af87787bb`）。

Windows 安装包将桌面和 Host 代码放在 `resources/app.asar`，需要直接从磁盘加载的原生依赖随 `resources/app.asar.unpacked` 交付。MCU 开发用的内置 Skill 指令、引用和脚本完整安装到 `resources/embeddedskills`，供 Host 和外部程序访问；厂商知识制作 Skill 位于 Host 资源目录 `resources/vendor-skills`，随应用代码交付。独立脚本使用本机可解析的 Python 3.10+，原生编译器、探针或通信依赖按所用 Skill 安装。IAR 托管绑定支持 `MCU_BUILD_IAR` 指定本机 IarBuild 路径，也搜索 `IAR_ROOT` 和 `EWARM_ROOT` 所指安装目录。 [技能目录与执行](subsystems/runtime-pi.md#技能目录)

打包和 CDP 验收使用 `%TEMP%/mcustudio-runs-v1` 下的独立暂存目录，正常结束时回收本轮副本。下次运行会检查满 24 小时的残留，在记录的进程已退出后回收。打包失败时可用 `MCU_KEEP_PACK_STAGE=1` 暂留现场供排查。通过 `MCU_PACK_STORE_DIR` 指定的外部依赖目录由调用方管理。

### 嵌入式工具环境

通过 pnpm desktop:dsh:host 启动的会话使用内置 embeddedskills。安装 Python 3.10+ 和所用工具链。有多套 Python 时用 MCU_PYTHON 指定解释器绝对路径。可从工作区会话要求「检查本机嵌入式工具环境」，运行 workflow diagnose 查看解释器、可发现的 Python 依赖与本机程序路径。工具路径按用户工具配置和工程 `mcustudio.json` 的 `tools`、环境变量、`PATH`、Windows 注册表、常见安装目录解析；Keil 支持 `MCU_UV4`、`KEIL_ROOT`、`KEIL_PATH`，IAR 支持 `MCU_BUILD_IAR`、`IAR_ROOT`、`EWARM_ROOT`。找不到时停止并要求用户提供完整路径，发现过程不递归扫描整个磁盘。

需要长期保存 Keil、IAR 或探针工具路径时，按配置示例保存到 `<home>/embeddedskills/tools.json`。`<home>` 默认是 `~/.mcustudio-harness`，可由 `MCUSTUDIO_HOME` 覆盖。将同一文件通过 `--tool-config` 传给 Workflow 诊断和 Keil 执行，两者都接受 `--uv4` 覆盖本次解析。单个工程可用 `workflow.py tool --name <工具名> --path <完整路径>` 登记到工程根 `mcustudio.json` 的 `tools` 段。该段保存本机路径，换机后重新登记。J-Link 的探针与端口绑定保存在工程 `.mcustudio/embeddedskills/config.json`。已有工程如需沿用配置，将原 `.embeddedskills/config.json` 中的项目设置迁入这个文件。 [工具配置示例](../apps/agent-host/resources/embeddedskills/firmware-workflow/config.example.json) · [Keil 配置](../apps/agent-host/resources/embeddedskills/keil/SKILL.md#配置) · [J-Link 配置](../apps/agent-host/resources/embeddedskills/jlink/SKILL.md#配置)

嵌入式 Skills 的硬件闭环先跑 `pnpm test:hil:usart -- --project all`（不接模型，直接执行 Keil/pyOCD/GDB/serial 脚本），再跑 `pnpm test:cdp:embeddedskills -- --project all`（真实模型 + CDP 会话 + 同一工作区的独立复核）。默认使用 OpenCode Go 的 `hy4-flash-free`（`high` 推理，走 Go 凭据）；`--model go|beam|hy4|free` 可切换 `deepseek-v4.1-flash`、`beam-free`、`hy4-flash-free` 或 OpenCode Zen 的 `deepseek-v4.1-flash-free`。加 `--discovery` 时不预写项目配置、不在 prompt 中给 COM/探针/Pack，用正常开发口吻让模型自行发现环境；默认隐藏窗口运行（`MCU_DESKTOP_HIDDEN=1`），需要观察界面时设 `MCU_DESKTOP_HIDDEN=0`。默认 SDK 为 `D:/Data/PY32F072_Firmware_V1.1.4`，可用 `MCU_USART_SDK`、`MCU_USART_PACK`、`MCU_USART_PROBE`、`MCU_USART_COM`、`MCU_PYTHON` 覆盖；脚本在临时 SDK 镜像中构建，不修改原始工程。真实模型和硬件烧录仅在用户明确要求后运行。

兼容桌面通过 `MCU_SESSION_MODE=coding|chat|task` 选择模式，真实工程使用 `MCU_WORKSPACE_ROOT`，task 另需 `MCU_CONTRACT_PATH`。通用模型配置为 `MCU_MODEL_PROVIDER`、`MCU_MODEL_ID`、`MCU_MODEL_BASE_URL`、`MCU_MODEL_API_KEY`、`MCU_MODEL_API`；自定义接口应显式指定 API。可选 `MCU_SESSION_ID` / `MCU_RUN_ID` / `MCU_COMMAND_ALLOWLIST` / `MCU_SANDBOX_MODE` / `MCU_TASK_PROMPT`。Host 由 Main 通过绝对路径 `MCU_STATE_ROOT` 指向 `<home>/workspaces/<workspaceId>`；独立 Host/脚本未注入时从 `MCUSTUDIO_HOME` 派生，也可显式指定单工程状态根。状态根自身不能是 junction/symlink。MCP 配置及信任见[安全](security.md#文件与执行)。

可用 `MCU_RG_PATH` 指定 Coding 检索使用的 `rg` 绝对路径。找不到可执行文件时，检索回执为 `unavailable`。可用 `MCU_PI_AGENT_DIR` 覆盖默认 Pi 目录 `~/.pi/agent`。工作区状态目录、偏好和恢复见[桌面壳](subsystems/desktop-shell.md#host-与工作区)。

忙时附件排队可通过 `MCU_CODING_ATTACHMENT_QUEUE=0` 停用。提交和恢复语义见[桌面协议](subsystems/desktop-protocol.md#提交与队列)。

注入式工作区依赖由 pnpm 硬链安装，变更源码后重新构建再启动。

桌面设置行为见[桌面渲染适配](subsystems/desktop-renderer.md#设置界面)、[桌面壳](subsystems/desktop-shell.md#本机设置与数据)和[安全](security.md#安全)。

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

结果默认保存在当前目录下的 `.cache/evaluations/subagents-<时间戳>/`，已由 Git 忽略。每次运行包含输入指纹、Harness 源码哈希、固定条件、每次报告、子报告及父/子/合计统计。缓存由提供方管理，未强制冷缓存；价目未知时不输出费用。汇总先校验相同条件和配对次数，再给出各任务的最小值、中位数、最大值；任一用量不完整时不生成该组完整 token 汇总。`qualityGate: not-evaluated` 和机械事实命中不能冒充质量通过，需另行对照源码核查结论、引用、未确认项、虚构实测与委派合理性。`--mode roles` 单独检查三个角色、两个 scout 同步提交、reviewer 缺 diff 返回、父取消和子提供方故障，默认每项一次，仅运行候选；故障项由运行器注入子请求错误，父模型仍是真实提供方，明确记录 `injectedChildError`；取消项在子会话运行后取消父轮次，缺失的中断用量保持未知。它们是显式委派的能力与生命周期检查，不与自主委派收益混算。小型合成工程不能证明真实复杂工程的生产力收益。
