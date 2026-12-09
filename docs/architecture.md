# McuStudio Harness：总架构

## 架构

```text
DSH React renderer → 白名单 preload → Electron main
                                      ↓ 私有消息通道
                            utilityProcess Agent Host
                                      ↓
                            runtime-pi → Pi SDK
                                      ↓
                          受控文件 / 命令 / 会话持久化
```

Electron main 管理窗口、系统目录选择、Host 生命周期和 IPC 校验。renderer 无 Node、文件系统、任意 IPC 或直连模型网络权限。独立 Host 执行模型与工具，前端通过统一客户端适配接收状态与动作结果。DSH 模式的 Windows 主窗口使用 40 DIP 自绘标题栏（`titleBarStyle: hidden` + `titleBarOverlay`），preload 在 DSH `data-shell-overlay` 挂载后放置本地化「应用」「编辑」入口，菜单由 main 原生 `Menu.popup` 弹出；编辑菜单向当前焦点编辑器发送撤销/重做/剪切/复制/粘贴/删除/全选按键，窗口按钮和标题栏颜色由 DSH AppFrame 与 renderer 测量结果同步。

| 路径 | 职责 |
|---|---|
| `vendor/dsh-frontend/` | 固定 DSH 的 HTML、完整前端来源、注册依赖图、资产、构建覆盖与来源 hash |
| `apps/desktop/src/` | Electron main / preload、Host 客户端、工程创建服务与资源目录、工程窗登记与任务首页、本地 DSH 入口、工作区注册与用户终端 |
| `apps/desktop/renderer/src/adapters/desktop-client/` | DSH 客户端与本地协议适配，保持浏览器边界。`sessions/activation.ts` 管理会话激活队列，`files/handlers.ts` 按工作区作用域处理文件读取与观察 |
| `apps/desktop/renderer/src/mcu/`、`account/`、`ui/` | 默认 DSH 注入的第一方项目、硬件、知识库、改动审查和账号界面，以及共享界面组件。接入由 `vendor/dsh-frontend/build.mjs` 管理 |
| `apps/desktop/renderer/src/main.tsx`、`App.tsx` 及其兼容组件 | Vite 构建的兼容 renderer，供 `--compat-desktop` 与对应测试使用。旧界面停止扩建 |
| `apps/agent-host/src/coding-service.ts` | Coding 组合根：Pi 会话、模型、工程工具与改动管理；装配项目知识库 Skill、查询与取证 |
| `apps/agent-host/src/session/` | 活动会话身份与 Pi 资源、轮次与队列状态，以及会话切换、关闭和删除的协调 |
| `apps/agent-host/src/agent-presets/` | 内置 Agent 预设注册表、会话组合边界与默认预设 |
| `apps/agent-host/resources/embeddedskills/`、`vendor-skills/` | 随应用交付的内置 Skill 根：前者供 `mcu` 预设，后者只供 `knowledge` 预设加载厂商知识制作 Skill |
| `apps/agent-host/src/knowledge/` | 知识 Host 模块：用户库、工程模板库、工程锁、轮次版本、受验查询、取证、卸载引用与硬件视图 |
| `apps/agent-host/src/entry.ts` | Host 入口及 Coding / chat / task 模式分派；task 才读取成功契约 |
| `packages/desktop-protocol` / `runtime-contracts` | IPC schema、游标、快照与运行时契约 |
| `packages/workspace-fs` | Main 和 Host 共用的工作区身份、路径校验与文件读取；窗口授权由 Main 管理，RPC 上下文由 Host 校验 |
| `packages/board` | Main 和 Host 共用的板卡网表解析、构建目标识别与快照校验；Main 保存板卡绑定，Host 读取工程配置并在会话中判断板卡适用性 |
| `packages/runtime-pi` | 唯一 Pi SDK 适配边界，会话、模型、事件映射、资源接入与受控只读子智能体 |
| `packages/agent-host` / `context-engine` | 工具、命令输出、上下文和兼容 Host 组合能力 |
| `packages/sandbox` | 路径防护、受控命令、Windows ACL / Job 进程管理 |
| `packages/event-store` | 只追加语义事件、索引、完整性检查与只读回放 |
| `packages/verifier` / `proposal-store` / `approval-service` / `policy-engine` / `tool-registry` | 仍运行的兼容 task 契约、不可变提案、审批、权限与工具注册；不作为 Coding 前置 |
| `packages/mcp-client` | Coding / 兼容 Host 的可信 MCP 客户端 |
| `scripts/` / `.agents/skills/` / `.github/` | 机械检查、可复用工作流和仓库元数据 |

工作区状态根为 `<home>/workspaces/<workspaceId>/`，其中 `<home>` 默认为 `~/.mcustudio-harness`，可由 `MCUSTUDIO_HOME` 覆盖。旧 `<workspace>/.mcu-desktop` 不自动导入 stateRoot，目录保留但新应用不读写；MCP 配置默认在 stateRoot 的 `mcp.json`，信任仍保存在 `<home>/mcp-trust.json`。状态根必须是 `<workspacesDir>/<workspaceId>` 本身，Main 绑定阶段拒绝 junction/symlink，查询、导出和子智能体复用同一检查。Pi 的 `~/.pi/agent` 只作为资源与凭据来源，不写会话状态。

工程内产品元数据统一放在 `.mcustudio/`：板卡快照在 `boards/<snapshot-id>/`，内置技能的配置、状态和日志在 `embeddedskills/`；工程根 `mcustudio.json` 保持人类可读的清单。[板卡证据](subsystems/knowledge-skills.md#板卡证据) · [技能目录](subsystems/runtime-pi.md#技能目录)

Pi SessionManager 是消息与模型上下文的真源，Host 快照只是投影。Agent Loop、Compaction、ResourceLoader 复用 Pi，不另写一套。语义事件是审计/回放依据，不能用 Pi 会话日志替代；事件追加 `fsync`、索引原子替换、单写锁与 hash 链保护完整性，不提供保密性。Coding Host 可显式启用受控只读子智能体：子会话也是 Pi `AgentSession`，但使用独立上下文和只读工具白名单，细节见[Pi 运行时边界](subsystems/runtime-pi.md#只读子智能体)。

原版 DSH 上下文仪表读取当前 Pi 会话的估算值；压缩后读数未知时隐藏，直到收到可计算的新回复。`/compact` 只在空闲会话调用 Pi 压缩，原始历史仍可查看；压缩期间不接受并发会话变更。Coding 不覆盖 Pi 自动压缩默认值（启用、预留 16384 tokens、保留最近 20000 tokens，阈值结合当前模型上下文窗口计算）——源码不传 `spec.compaction`，实际阈值取决于 stateRoot 的 `agent/settings.json` 现状；若该文件写入 `enabled:false`，自动压缩会被关闭，「不覆盖」不等于「保证启用」。工程规则、本地 Skill 由 DefaultResourceLoader 从只读 Pi home 与工程目录加载，会话和压缩状态写入 stateRoot。成功压缩在 Pi 会话文件追加 `compaction`，语义事件 `context.compacted.summaryRef` 指向该条目；取消或失败不产生成功事件。

当前 Pi 固定为 1.8.0，根开发依赖与 `runtime-pi` 生产依赖版本一致。适配依赖 `context_with_system` 重建动态系统提示、`tool_call` 绑定审批、`agent_before_settle` 执行兼容 task 验证，`agent_settled` 通知空闲；后者与 `agent_before_settle` 不是替代关系。升级前核对目标版本的事件类型与时序、ModelRuntime、资源加载、用量桶及压缩签名，运行 runtime-pi、Coding 和 task 回归与 DSH Electron 测试，不能根据参考项目使用了另一事件就断言旧事件已移除或只改版本号。

基础 Coding 组合根不装配 ProposalStore / ApprovalService / Verifier；兼容 task 的完成语义见[完成语义](product.md#完成语义)。恢复只读历史，不重新执行未知副作用。模型、会话、工具、工作区状态必须按当前实例和会话投影，迟到结果不得污染新会话。

固件构建、烧录、调试与串口由 embeddedskills（workflow / keil / iar / gcc / makefile / eide、pyocd / openocd / jlink / probe-rs、gdb、serial）经受控命令执行。main 只负责 Coding 会话、窗口、权限与工程资料；编译结果以命令回执与日志为证据，不引入独立的构建操作进程、构建记录或执行可视化服务。

## 工程创建与固件会话

1. **读取资源。** 「知识库」从用户配置的厂商源读取 `mcustudio-vendor-catalog/1` 目录；厂商源可以是 HTTPS 仓库/目录地址，也可以是本地打包输出目录。厂商模板提供生成器、Core 骨架和 IDE 布局。系列知识包提供料号、封装、工程参数和包内 SDK，也交付手册资料和系列 Skill。桌面用目录中的 `supports[]` 匹配可创建组合。[资源目录与下载](../apps/desktop/src/studio-assets.ts)
2. **创建工程。** 表单的一次提交依次调用 Main 预检和创建。预检校验 7z 或 ZIP 归档，可登记已验证的模板，并暂存待安装的知识包。创建服务复核目标路径、资源版本与指纹、SDK 和 `planHash`，安装待用知识包并生成、校验工程。成功后排他写入 `mcustudio.json`，保存模板与知识包引用、目标和创建回执。[资源装配](../apps/desktop/src/studio-project-runtime.ts) · [创建服务](../apps/desktop/src/project-creation.ts)
3. **打开工程会话。** Renderer 在生成成功后登记并打开工作区。Host 按工程绑定发现模板 Skill，并在每个新轮次加载对应版本的系列 Skill。默认首轮为一次普通编译请求，由固件 Skill 接管。[桌面入口与回执](subsystems/desktop-renderer.md#工程资料与知识库) · [工程绑定与轮次](subsystems/knowledge-skills.md#工程锁与轮次版本)
4. **增量接入外设。** Agent 基于当前工程源码、系列参数及 SDK 编辑外设文件和构建目标，按需查手册。Studio 布局的 MDK 工程可运行只读检查脚本，检查源码接入、分组、include、define、启动向量、链接与 Flash 配置，再编译当前目标。有设备行为要求时单独验证板上结果。[外设接入后的工程检查](../apps/agent-host/resources/embeddedskills/firmware-workflow/references/peripheral-integration.md)

## DSH 复用边界

知识库沿用 DSH 的侧栏与主面板插槽。会话模块构建时调用第一方注册入口，入口管理面板、导航监听和新工程会话交接。[注册入口](../apps/desktop/renderer/src/mcu/register-knowledge-panel.tsx)

从原 `index.html` 与注册图构建当前保留的整个客户端，保留 store、slots、locale、shortcuts、CSS、懒加载、只读文件/文档预览、文档 worker 和必要客户端注册；代码写入由 Agent 工具完成，不提供独立代码编辑器。当前构建输入记录在 `vendor/dsh-frontend/manifest.json`；`build.mjs` 在普通构建写入产物前也强制核验全部来源 SHA-256。构建覆盖中的 `branding.mjs` 统一替换八种语言的产品文案、模型服务和凭据帮助，不修改原始字典、内部 ID、实际模型名或许可。未接本地能力的 Session Log 上传设置从注册图裁掉。

保留的客户端模块允许在构建时将上游内部 ID 解析到本地 vendor 源码；应用和工作区包禁止引入 `@deepseek-ai/*` 运行时依赖，不接 DSH Agent Loop、服务端和完整插件平台。只有 `packages/runtime-pi` 可以 import `@earendil-works/pi-*`；领域代码不得依赖 Pi。

移植先更新根 `vendor-provenance.json`，再运行 `pnpm vendor:render` 同步 Markdown 视图，保留来源提交、路径、改动、许可、维护人与验证命令。当前许可通知见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)，不能因清理删掉仍交付的许可。
