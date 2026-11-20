# Agent Desktop：总架构

## 架构

```text
DSH React renderer → 白名单 preload → Electron main
                                      ↓ 私有消息通道
                    ┌─────────────────┴──────────────────┐
            utilityProcess Agent Host          utilityProcess Operation Host
                    ↓                                      ↓
            runtime-pi → Pi SDK                    SQLite（userData/mcu）
                    ↓
          受控文件 / 命令 / 会话持久化
```

Electron main 管理窗口、系统目录选择、Host 生命周期和 IPC 校验。renderer 无 Node、文件系统、任意 IPC 或直连模型网络权限。独立 Host 执行模型与工具，前端通过统一客户端适配接收状态与动作结果。操作 Host 由 main 独立启动、不阻塞开窗，退出前先请求优雅停止，超时才强停。DSH 模式的 Windows 主窗口使用 40 DIP 自绘标题栏（`titleBarStyle: hidden` + `titleBarOverlay`），preload 在 DSH `data-shell-overlay` 挂载后放置本地化「应用」「编辑」入口，菜单由 main 原生 `Menu.popup` 弹出；编辑菜单向当前焦点编辑器发送撤销/重做/剪切/复制/粘贴/删除/全选按键，窗口按钮和标题栏颜色由 DSH AppFrame 与 renderer 测量结果同步。

| 路径 | 职责 |
|---|---|
| `vendor/dsh-frontend/` | 固定 DSH 的 HTML、完整前端来源、注册依赖图、资产、构建覆盖与来源 hash |
| `apps/desktop/src/` | Electron main / preload、Host 客户端、工程窗登记与任务首页、本地 DSH 入口、工作区注册与用户终端 |
| `apps/desktop/renderer/src/adapters/desktop-client/` | DSH 客户端与本地协议适配，保持浏览器边界 |
| `apps/desktop/renderer/src/` 其余部分 | 显式兼容 renderer；供兼容入口与 E2E 使用，停止扩建 |
| `apps/agent-host/src/coding-service.ts` | Coding 组合根：Pi 会话、模型、工程工具与改动管理；按受控开关装配知识工具与 Skill |
| `apps/agent-host/src/knowledge/` | 知识 Host 模块：工程绑定、上下文生命周期、固定入口执行器、历史与重放 |
| `apps/agent-host/src/entry.ts` | Host 入口及 Coding / chat / task 模式分派；task 才读取成功契约 |
| `apps/operation-host/src/` | MCU 操作 Host，负责工程占用、Windows 构建执行，以及 `userData/mcu` 内的 SQLite 状态和日志 |
| `packages/desktop-protocol` / `runtime-contracts` | IPC schema、游标、快照与运行时契约 |
| `packages/runtime-pi` | 唯一 Pi SDK 适配边界，会话、模型、事件映射、资源接入与受控只读子智能体 |
| `packages/agent-host` / `context-engine` | 工具、命令输出、上下文和兼容 Host 组合能力 |
| `packages/sandbox` | 路径防护、受控命令、Windows ACL / Job 进程管理 |
| `packages/event-store` | 只追加语义事件、索引、完整性检查与只读回放 |
| `packages/verifier` / `proposal-store` / `approval-service` / `policy-engine` / `tool-registry` | 仍运行的兼容 task 契约、不可变提案、审批、权限与工具注册；不作为 Coding 前置 |
| `packages/mcp-client` | Coding / 兼容 Host 的可信 MCP 客户端 |
| `packages/knowledge-assets` | 受管知识资产的暂存、原子发布、可见索引、固定引用解析与受管原件读取 |
| `scripts/` / `.agents/skills/` / `.github/` | 机械检查、可复用工作流和 CI |

Pi SessionManager 是消息与模型上下文的真源，Host 快照只是投影。Agent Loop、Compaction、ResourceLoader 复用 Pi，不另写一套。语义事件是审计/回放依据，不能用 Pi 会话日志替代；事件追加 `fsync`、索引原子替换、单写锁与 hash 链保护完整性，不提供保密性。Coding Host 可显式启用受控只读子智能体：子会话也是 Pi `AgentSession`，但使用独立上下文和只读工具白名单，细节见[Pi 运行时边界](subsystems/runtime-pi.md#只读子智能体)。

原版 DSH 上下文仪表读取当前 Pi 会话的估算值；压缩后读数未知时隐藏，直到收到可计算的新回复。`/compact` 只在空闲会话调用 Pi 压缩，原始历史仍可查看；压缩期间不接受并发会话变更。Coding 不覆盖 Pi 自动压缩默认值（启用、预留 16384 tokens、保留最近 20000 tokens，阈值结合当前模型上下文窗口计算）——源码不传 `spec.compaction`，实际阈值取决于 `getAgentDir()/settings.json` 现状；若该文件写入 `enabled:false`，自动压缩会被关闭，「不覆盖」不等于「保证启用」。工程规则、本地 Skill 由 DefaultResourceLoader 加载。成功压缩在 Pi 会话文件追加 `compaction`，语义事件 `context.compacted.summaryRef` 指向该条目；取消或失败不产生成功事件。

当前 Pi 固定为 1.5.0，根开发依赖与 `runtime-pi` 生产依赖版本一致。适配依赖 `context_with_system` 重建动态系统提示、`tool_call` 绑定审批、`agent_before_settle` 执行兼容 task 验证，`agent_settled` 通知空闲；后者与 `agent_before_settle` 不是替代关系。升级前核对目标版本的事件类型与时序、ModelRuntime、资源加载、用量桶及压缩签名，运行 runtime-pi、Coding 和 task 回归与 DSH Electron 测试，不能根据参考项目使用了另一事件就断言旧事件已移除或只改版本号。

基础 Coding 组合根不装配 ProposalStore / ApprovalService / Verifier；兼容 task 的完成语义见[完成语义](product.md#完成语义)。恢复只读历史，不重新执行未知副作用。模型、会话、工具、工作区状态必须按当前实例和会话投影，迟到结果不得污染新会话。

Windows 构建执行通过 main 与操作 Host 的私有通道发起。main 读取工程根的 `mcustudio.json`，解析本机 Make 与工具身份，把不可变配置快照登记到操作 Host；只有 Host 确认的修订能被页面引用，页面只提交配置编号、修订与请求编号。操作 Host 在派发闸口生成执行计划与影响评估，并把命令、工作目录、输出范围、输入摘要与计划摘要交给页面；标准档必须由用户看过这些事实后显式确认，强/双档在缺少更强确认入口时保持待确认、不派发。确认时重新核对配置修订、工具身份与起始输入，任一事实变化都退回待确认。计划与审批绑定同一份已展示计划，派发意图、派发序号、运行令牌与工程占用在同一事务写入。执行时先让输入监测就绪再取起始快照，把挂起的 Make 纳入 Job；main 复制并登记查询与停止句柄后回执，Host 再恢复 Make。Make 以 ACL 沙箱的受限令牌启动，只能写入工程目录与沙箱临时目录；拿不到受限令牌时不派发。结束时封存监测、扫描编译依赖、收集本次输出目录的 HEX 并回读归档。只有退出码为 `0`、监测覆盖完整、依赖全部落在监测根内、输入快照无缺口、HEX 格式与新鲜度可核验且归档校验通过时，记录才是「已结束 · 构建成功」并提供产物指纹；其余情况分别记「产物未确认」「构建失败」「已停止」或「结果未知」，不提供可用 HEX。重启后不重放：等待项按守卫取消，已派发但没有可核实结果的转「结果未知」并保持占用，直到取得释放证据才解除。记录、计划与结果的字段语义以 D-04 首条构建所需的 DD-06 子集为准。

## DSH 复用边界

从原 `index.html` 与注册图构建当前保留的整个客户端，保留 store、slots、locale、shortcuts、CSS、懒加载、只读文件/文档预览、文档 worker 和必要客户端注册；代码写入由 Agent 工具完成，不提供独立代码编辑器。当前构建输入记录在 `vendor/dsh-frontend/manifest.json`；`build.mjs` 在普通构建写入产物前也强制核验全部来源 SHA-256。构建覆盖中的 `branding.mjs` 统一替换八种语言的产品文案、模型服务和凭据帮助，不修改原始字典、内部 ID、实际模型名或许可。未接本地能力的 Session Log 上传设置从注册图裁掉。

保留的客户端模块允许在构建时将上游内部 ID 解析到本地 vendor 源码；应用和工作区包禁止引入 `@deepseek-ai/*` 运行时依赖，不接 DSH Agent Loop、服务端和完整插件平台。只有 `packages/runtime-pi` 可以 import `@earendil-works/pi-*`；领域代码不得依赖 Pi。

移植先更新根 `vendor-provenance.json`，再运行 `pnpm vendor:render` 同步 Markdown 视图，保留来源提交、路径、改动、许可、维护人与验证命令。当前许可通知见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)，不能因清理删掉仍交付的许可。
