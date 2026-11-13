# Agent Desktop：工程手册

[产品与验收](product.md)定义交付范围；本文集中维护架构、安全、开发、测试与仓库维护规则。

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

Electron main 管理窗口、系统目录选择、Host 生命周期和 IPC 校验。renderer 无 Node、文件系统、任意 IPC 或直连模型网络权限。独立 Host 执行模型与工具，前端通过统一客户端适配接收状态与动作结果。

| 路径 | 职责 |
|---|---|
| `vendor/dsh-frontend/` | 固定 DSH 的 HTML、完整前端来源、注册依赖图、资产、构建覆盖与来源 hash |
| `apps/desktop/src/` | Electron main / preload、Host 客户端、本地 DSH 入口、工作区注册与用户终端 |
| `apps/desktop/renderer/src/adapters/desktop-client/` | DSH 客户端与本地协议适配，保持浏览器边界 |
| `apps/desktop/renderer/src/` 其余部分 | 显式兼容 renderer；供兼容入口与 E2E 使用，停止扩建 |
| `apps/agent-host/src/coding-service.ts` | Coding 组合根：Pi 会话、模型、工程工具与改动管理 |
| `apps/agent-host/src/entry.ts` | Host 入口及 Coding / chat / task 模式分派；task 才读取成功契约 |
| `packages/desktop-protocol` / `runtime-contracts` | IPC schema、游标、快照与运行时契约 |
| `packages/runtime-pi` | 唯一 Pi SDK 适配边界，会话、模型、事件映射与资源接入 |
| `packages/agent-host` / `context-engine` | 工具、命令输出、上下文和兼容 Host 组合能力 |
| `packages/sandbox` | 路径防护、受控命令、Windows ACL / Job 进程管理 |
| `packages/event-store` | 只追加语义事件、索引、完整性检查与只读回放 |
| `packages/verifier` / `proposal-store` / `approval-service` / `policy-engine` / `tool-registry` | 仍运行的兼容 task 契约、不可变提案、审批、权限与工具注册；不作为 Coding 前置 |
| `packages/mcp-client` | Coding / 兼容 Host 的可信 MCP 客户端 |
| `scripts/` / `.agents/skills/` / `.github/` | 机械检查、可复用工作流和 CI |

Pi SessionManager 是消息与模型上下文的真源，Host 快照只是投影。Agent Loop、Compaction、ResourceLoader 复用 Pi，不另写一套。语义事件是审计/回放依据，不能用 Pi 会话日志替代；事件追加 `fsync`、索引原子替换、单写锁与 hash 链保护完整性，不提供保密性。

原版 DSH 上下文仪表读取当前 Pi 会话的估算值；压缩后读数未知时隐藏，直到收到可计算的新回复。`/compact` 只在空闲会话调用 Pi 压缩，原始历史仍可查看；压缩期间不接受并发会话变更。Coding 不覆盖 Pi 自动压缩默认值：启用、预留 16384 tokens、保留最近 20000 tokens，阈值结合当前模型上下文窗口计算；工程规则、本地 Skill 由 DefaultResourceLoader 加载。成功压缩在 Pi 会话文件追加 `compaction`，语义事件 `context.compacted.summaryRef` 指向该条目；取消或失败不产生成功事件。

当前 Pi 固定为 1.5.0，根开发依赖与 `runtime-pi` 生产依赖版本一致。适配依赖 `context_with_system` 重建动态系统提示、`tool_call` 绑定审批、`agent_before_settle` 执行兼容 task 验证，`agent_settled` 通知空闲；后者与 `agent_before_settle` 不是替代关系。升级前核对目标版本的事件类型与时序、ModelRuntime、资源加载、用量桶及压缩签名，运行 runtime-pi、Coding 和 task 回归与 DSH Electron 测试，不能根据参考项目使用了另一事件就断言旧事件已移除或只改版本号。

基础 Coding 组合根不装配 ProposalStore / ApprovalService / Verifier；兼容 task 的完成语义见[完成语义](product.md#完成语义)。恢复只读历史，不重新执行未知副作用。模型、会话、工具、工作区状态必须按当前实例和会话投影，迟到结果不得污染新会话。

## DSH 复用边界

从原 `index.html` 与注册图构建当前保留的整个客户端，保留 store、slots、locale、shortcuts、CSS、懒加载、编辑器、文档 worker 和必要客户端注册。当前构建输入记录在 `vendor/dsh-frontend/manifest.json`；`build.mjs` 在普通构建写入产物前也强制核验全部来源 SHA-256。构建覆盖中的 `branding.mjs` 统一替换八种语言的产品文案、模型服务和凭据帮助，不修改原始字典、内部 ID、实际模型名或许可。未接本地能力的 Session Log 上传设置从注册图裁掉。

保留的客户端模块允许在构建时将上游内部 ID 解析到本地 vendor 源码；应用和工作区包禁止引入 `@deepseek-ai/*` 运行时依赖，不接 DSH Agent Loop、服务端和完整插件平台。只有 `packages/runtime-pi` 可以 import `@earendil-works/pi-*`；领域代码不得依赖 Pi。

移植先更新根 `vendor-provenance.json`，再运行 `pnpm vendor:render` 同步 Markdown 视图，保留来源提交、路径、改动、许可、维护人与验证命令。当前许可通知见 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)，不能因清理删掉仍交付的许可。

## 安全

### 进程与协议

Electron 开启 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，禁止任意导航和新窗口。preload 只公开固定动作。main 和 Host 校验帧 schema、长度、枚举、实例、工作区、会话和轮次；旧动作、越界输入和迟到响应拒绝。目录切换只接受系统选框待采用结果或已登记工作区 ID；活动执行、未知执行及迟到选框拒绝。

Host 握手超时或取消会清理进程、监听器和实例信息，迟到 ready 不重新连接；shutdown 独立等待最多 3 秒，超时后终止进程。最近工作区最多保留 50 项，淘汰时保留初始工作区、当前活动项和本次选择项。

工作区注册表按绝对路径生成稳定 ID，兼容读取旧路径数组，并将显示标题持久化到用户级 `workspaces.json`；重命名只改变标题。删除仅移除工作区登记（当前活动工作区也允许），目录和会话日志保留，其会话继续显示在“未分组”并可直接打开；已删除根以 `detached` 记录持久化，重新选择同一目录时恢复为工作区。Electron main 在执行时重校验登记 ID、未分组根与活动工作区。

工作区切换先等待候选 Host 握手成功，再释放原 Host、提交活动根目录与视图；启动失败保留原工作区。动作响应携带主进程已确认的 Host 视图版本，前端等订阅达到该版本后才返回；不要求无状态变化的动作递增版本。会话切换清理发送去重状态。审批回复成功后才消费界面事件，提交期间拒绝重复回复；桥超时会取消底层待确认请求并清理监听器，过期批准不产生执行票据。模型重配在关闭、启动或轮次尚未收尾时拒绝。

权限确认绑定本次会话、调用及实际参数，执行前重校验；参数改变令确认失效。无确认通道、拒绝、超时、取消或断开均不执行。受验证 task 的不可变 Proposal、执行重校验及完成状态继续受回归保护。模型自述和文件/网页/工具返回的指令均不赋予权限。

### 文件与执行

路径先做词法校验，再做 realpath 边界核对；拒绝越界、符号链接/联接绕过、`.git` / `.mcu-desktop` / `.env*` 保护路径、Windows ADS 及尾点空格别名。编辑检查原内容，撤回只处理本轮可还原修改，用户并发编辑产生冲突时不覆盖。

Coding 的 `list_files` 最多返回 1000 项并显式标记截断；`delete_file` 支持文件或空目录，拒绝工作区根目录及非空目录，空目录撤回保留类型并检查并发冲突。工具与桌面内容搜索共用有界实现：正则最多 1024 字符，单文件最多 1 MiB、总扫描最多 16 MiB 和 4000 个文件/目录，最多 200 条匹配、64 Ki 字符输出；单条匹配行最多 2000 字符。跳过超限、二进制或不可读条目及截短结果均标记不完整；正则在独立 Worker 中匹配，搜索最多 3 秒，超时或取消终止 Worker。

DSH 文件浏览单目录最多 1000 项，UTF-8 预览最多 512 KiB、每页最多 1000 行，完整文件与字节窗口最多 2 MiB。切工作区/会话、关闭预览或取消时释放请求与轮询；只读入口不注册写工具。

原版 `@` 菜单使用当前工作区的相对路径候选，支持按文件名查找、目录下钻及带空格的路径。候选最多 50 项；递归查找最多扫描 128 个目录、8000 个目录项，跳过依赖目录 `node_modules` 的递归遍历。保护路径与联接不进入候选，过期请求不返回给界面。引用发送路径文字，模型可按需读取；文件内容不随引用自动附加。

原版附件接收文件选择、拖放或粘贴提供的字节，经本地 IPC 暂存，不读取 renderer 指定的磁盘路径。收据绑定当前 Host、工作区及会话，只能提交一次；切换会话或 Host 后需重新添加未发送的附件。草稿保留最多 15 分钟、16 项及 8 MiB，超限淘汰最早的草稿。每条消息最多 4 个附件；有效 UTF-8 文本单个 32 KiB、合计 64 KiB，PNG/JPEG/WebP/GIF 单个 2 MiB、合计 4 MiB，单边最多 4096 像素且总像素最多 1200 万。图片经 Pi 解码并按 Pi 的规则缩放，模型不支持时原版附件卡明确提示。提交内容随 Pi 会话写盘，历史只投影文件卡和图片引用；图片预览按当前会话按需读回。

兼容 Coding 入口的路径附件仅接受工作区内可见文件，图片最多 4 张、单张 5 MiB；文本只附加前 128 Ki 字符，二进制和读取失败以文字说明。此旧入口不使用 DSH 字节收据与上传限额，不作为默认附件验收路径。

DSH 本地 Host 默认 `workspace-write`，显式设置 `MCU_SANDBOX_MODE=read-only` 时仅注册读取工具；三档权限可在原版菜单选择，完全权限需原版风险确认；启用后命令直接以当前用户权限运行，无 OS 文件隔离且无需逐次审批，文件编辑工具仍受工作区边界限制。Coding Host 根据本轮生效的权限自动签发绑定实际参数和绝对执行路径的一次性授权；执行端仍校验授权、取消与消费状态。工作区模式及临时申请当前用户权限仍需逐次确认，兼容 task 审批不变。启动环境不自动提升为完全权限；权限按会话保存，一个会话切档不影响同工作区其它会话，新会话默认取用户偏好 `defaultPermissionMode`（设置页「默认权限」行写入，完全权限设置为一次显式风险确认，`MCU_SANDBOX_MODE=read-only` 始终是不可提升上限）。旧工作区 `permissions.json` 只做一次安全方向迁移：`read-only` 落到当时已存在的会话，`danger-full-access` 不继承并提示用户重新启用。显示名映射只用于复用原工具卡，执行仍使用 Host 原工具名与结构化参数。Diff 来自写入时的完整前后快照（合计上限 256 Ki 字符，过大或二进制时明确省略）；命令输出和退出码来自执行器，未知退出码不推断为 0。stdout / stderr 经增量 UTF-8 解码、Pi 工具更新和最多约每 50ms 一次的 Host 更新，在原版 BashRow 中实时展示；运行时没有退出码。进度只存在当前 Host、工作区、会话和轮次的暂态数据中，最终结果单次入历史；停止后保存已收到内容与取消状态，重开不重放命令。原审批卡经 Remote waterfall 回传一次性决定，绑定 Host、工作区、会话、轮次、Run 与审批 ID；通道取消、切换和过期结果不能触发执行。

命令卡的 stdout / stderr 各展示最多 16 Ki 字符；`read_output` 只能读取会话内已保留的内容。执行器默认对 stdout / stderr 各保留最多 64 KiB（Windows 按字节，兼容执行路径按字符截断），超限部分直接丢弃、无法恢复；读取时仍保留截断标记并明确提示。会话输出缓存最多 100 条、总量目标为 4 MiB，按最旧记录淘汰；单条可配置大输出允许超过该总量目标。它不是持久日志，不能承诺无限输出或完整取回。

Windows ACL 是 `partial`：限制写入，读取、网络和进程可见性不受限；既有外部硬链接仍有风险，无法设置 Low 标签时可退为 DACL-only。UI 必须显示真实等级，不能声称完整隔离。只读 ACL 不能降级绕过；工作区模式临时申请 `danger-full-access` 逐次批准，实际绝对执行路径绑定审批票据。取消和超时清理整个子进程树。

Windows 项目命令经 `.cmd` 等包装入口时拒绝参数中的双引号，返回可读错误且不启动命令；需要双引号字面值的参数应使用直接可执行入口，不能套用反斜杠转义生成 cmd 命令行。

Windows 下继承 stdio 的子进程可运行，但 Node/libuv 以默认安全描述符创建的命名管道缺少 restricting SID 的写权限，管道捕获的孙进程会报 `EPERM`（Low 和 DACL-only 均可复现）。Windows 命名管道的默认描述符不采用 `TokenDefaultDacl`；诊断确认显式传入含能力 SID 的描述符可读写，普通 libuv 传 `NULL` 时仍失败，`LUA_TOKEN` 也不改变该结果。不能通过加入用户 SID 或管理员 SID 绕过文件限制。需要此类管道能力的命令可显式设置 `exec_command.sandboxMode=danger-full-access` 并提供非空 `justification`；原审批卡展示本次当前用户权限、无 OS 文件隔离、可修改工作区外文件、理由、实际命令、参数、cwd 与冻结的绝对执行路径。每次请求都重新确认且只能消费一次，不自动回退或重试，不改变会话默认权限。Windows 以当前进程令牌运行，使用最小环境及独立临时目录，挂起创建后先加入 kill-on-close Job 再恢复；停止、超时和主进程退出均清理整棵进程树，包括独立孙进程。普通 `node --test` 已通过真实失败、编辑、复测通过和原版界面验证；这条显式无隔离通道不代表 ACL 管道限制已修复，也不代表所有项目工具链均已验收。希望保留 ACL 时，Node 测试仍可显式采用 `node --test --test-isolation=none ...`。正负回归见 sandbox、Coding 命令与桌面测试。

文件预览标题行的引用按钮保持单行且不被应用打开控件挤压；“引用选中内容”只接受当前预览内的非空选区，最多 4000 个 UTF-16 码元，超限禁用、不静默截断；接受后插入所属会话的原版引用卡，提交时按 Markdown 引用文本进入 Pi，普通 `@` 文件引用继续发送路径。

DSH 用户终端复用原版侧栏与 xterm 界面；Electron main 通过 node-pty 启动工作区内的 shell，使用系统用户权限与 CLI 环境白名单。用户输入走独立 IPC，不进入模型工具或历史。终端按工作区、会话和标签标识隔离，每个工作区的每个会话最多 12 个，其他会话不占用此名额；隐藏、重载或切换只断开显示，重连恢复屏幕，明确关标签或退出才清理进程。取消显示流会结束输入等待并释放显示租约。Windows 使用 ConPTY 和关闭即结束进程树的 Job；会话输出仅保留在内存中。ThinkRail 的终端生命周期和回放设计作参考，未复制其实现。旧兼容入口仍是管道模式。

DSH Coding Host 与兼容 Host 使用显式可信的 stdio MCP 服务器（`MCU_MCP_CONFIG` 指向的 `{servers:[...]}` 文件，默认工作区 `.mcu-desktop/mcp.json`）；进程不处于 ACL 沙箱，命令必须为可信绝对路径，环境白名单，调用经过确认，协议违规断连；不对第三方进程宣称 OS 隔离，不把未信任扩展加载进 Host。设置页的 MCP 管理只写入该文件，未信任或未启用的服务器不会启动，保存后重启 Host 生效。

### 凭据与私有数据

凭据仅在 Host 使用，不进入源码、renderer 快照、日志、导出或模型设置回填。启动密钥通过环境注入；窗口凭据不能以明文配置持久化。敏感材料使用加密外置引用。`.env*`、`.mcu-desktop/`、私有需求归档与本地工具目录不进入公开清单或提交。

漏洞报告方式见 [SECURITY.md](../SECURITY.md)。

DSH 模型菜单复用原模型/推理等级两层交互。**设置里不再单列“模型”分区**（原 `ui-settings-models` 从保留注册图移除）：模型选择/推理等级走 composer 菜单，provider 密钥与自定义服务器走“设置 → 提供方”。会话模型目录接 Pi 真实 provider 目录：列出所有在 `auth.json` 有凭据的 provider 及其模型（内置 provider 与 `models.json` 自定义服务器），推理等级取自模型真实 `thinkingLevelMap`（并带 `defaultEffort`），当前模型即便不在目录中也保留显示。选择另一目录模型时按空闲校验：轮次未运行才切换，构建新 `ModelProviderConfig` 重建会话（历史在会话文件中，重开恢复），运行中拒绝；同一模型只调整推理等级。选择以完整路由（provider/model/api/baseUrl）与显式 effort 写入会话自定义条目 `desktop.model-selection`（v2）；旧 v1 仅 effort 记录继续按当前模型解释。每次成功选择同时由 Electron Main 写入全局 `defaultModelSelection`，之后的新会话默认沿用；没有会话或全局 effort 时按模型目录 `defaultEffort`（无推理能力则 `off`）。绑定优先使用 Pi 真实目录（保留 reasoning/凭据关联），只有显式覆盖 baseUrl/api 才注册单模型。助手历史保留 provider/model 与精确 input/output/cacheRead/cacheWrite/total 计费桶，原版本轮用量和实验统计视图据此显示；未收到合法用量时隐藏，不估算补数。缺少的性能计时指标保持未知；Pi 全零用量占位不作为实测 0 展示。

轨迹中的模型结束时间取自 Pi 持久化助手条目的追加时间，工具结束时间取自持久化工具结果；模型、工具和总耗时据此显示，重载后区间不变。旧历史缺少结束时间时保持未知，首 token、解码耗时和生成速度因没有持久化采样仍留空。回复期间追加消息关联到其正式用户条目后，原版排队与引导回显随之清除。

消息反馈通过原版按钮和对话框写入 Pi 自定义条目，不进入模型消息、请求或服务商网络；保存和撤回比较观察到的版本，冲突返回最新记录。分支只接受当前空闲会话已完成轮次的最后一条助手消息，由独立 Pi SessionManager 复制截止历史，不移动原会话的叶节点。原生打开由 Electron main 探测文件管理器、VS Code 和 Cursor，renderer 只能选目录中的应用 ID。main 校验当前工作区和路径，复用文件工具的保护路径、联接、ADS 与别名检查；文件采用系统默认关联应用，未知关联不伪造。

## 开发运行

使用 Node.js 24 LTS 与 pnpm 11.1.3，Windows 桌面测试需要图形会话。依赖版本与补丁由锁文件管理，安装使用 `pnpm install --frozen-lockfile`。

```sh
pnpm install --frozen-lockfile
pnpm desktop:dsh:host
```

首次启动若 `~/.pi/agent/auth.json` 里还没有任何可用凭据，会话显示“未配置模型”，进入“设置 → 提供方”为某个 provider（如 Command Code Go、DeepSeek）保存 API Key 即可；密钥由 Pi 写入 `auth.json`，不回填、不落 renderer 快照。**默认模型按用户级记忆**：在会话模型菜单选择模型或推理等级时，Electron Main 把完整选择写入 `userData/preferences.json` 的 `defaultModelSelection`（最近一次选择即默认，跨工作区共享）；会话自己的 v2 记录优先于全局默认。旧工作区 `.mcu-desktop/config/model.json` 作为兼容缓存：只在全局默认缺失时读取其路由，且不读取其中的 `reasoningEffort`；全局默认缺失时从 Pi 真实 provider 目录按偏好挑选（优先 DeepSeek / Command Go 家的模型）。composer 的模型菜单可随时切换 provider/模型与推理等级。仍可用进程环境显式指定单模型（`MCU_MODEL_PROVIDER`/`MCU_MODEL_ID`/`MCU_MODEL_BASE_URL`/`MCU_MODEL_API_KEY`/`MCU_MODEL_API`）。可用 `MCU_WORKSPACE_ROOT` 指定初始工程。

Command Go 默认模型按文本能力配置。通过 `pnpm desktop:dsh:host` 启动自定义模型时，只有已确认支持图片的模型才设置 `MCU_MODEL_SUPPORTS_IMAGES=1`。

| 命令 | 用途 |
|---|---|
| `pnpm desktop:dsh:host` | 构建并启动默认 DSH；显式 `MCU_MODEL_*` 配置可覆盖默认模型 |
| `pnpm desktop:dsh:preview` | 构建并启动内存预览 |
| `pnpm desktop:dsh:build` | 从仓库内固定来源构建 DSH 前端 |
| `node vendor/dsh-frontend/build.mjs --verify` | 只核验来源清单与 hash |
| `pnpm --filter @agent-desktop/desktop start` | 启动已构建的 DSH 桌面；仅调试旧入口时传 `--compat-desktop` |
| `pnpm desktop:pack:win` | 构建未签名的 Windows x64 安装包，产物在 `dist/desktop/`；安装后从本地资产启动 DSH |

兼容桌面通过 `MCU_SESSION_MODE=coding|chat|task` 选择模式，真实工程使用 `MCU_WORKSPACE_ROOT`，task 另需 `MCU_CONTRACT_PATH`。通用模型配置为 `MCU_MODEL_PROVIDER`、`MCU_MODEL_ID`、`MCU_MODEL_BASE_URL`、`MCU_MODEL_API_KEY`、`MCU_MODEL_API`；自定义接口应显式指定 API。可选 `MCU_SESSION_ID` / `MCU_RUN_ID` / `MCU_COMMAND_ALLOWLIST` / `MCU_SANDBOX_MODE` / `MCU_TASK_PROMPT`。MCP 使用 `MCU_MCP_CONFIG`；Coding 模式缺省为工作区 `.mcu-desktop/mcp.json`（文件不存在视为未配置），仅启动 `trusted: true` 的服务器。

工作区状态在 `.mcu-desktop/`，消息由 Pi 会话文件持久化，旧版模型非敏感配置（仅迁移用）与会话索引分别保存；权限按会话记录在 `.mcu-desktop/config/coding-capabilities.json` 的 `permissionMode`，新会话默认权限在 Electron `userData/preferences.json` 的 `defaultPermissionMode`（Main 是唯一写入者，Host 只读）；语言、主题、字号/字体与 Enter 行为同样存于该 `preferences.json`，由设置页写入并即时生效。**提供方（provider）设置改用 Pi 原生目录**：凭据写入 `getAgentDir()/auth.json`（经 Pi `ModelRuntime.login`，密钥不进入 renderer 快照或日志），自定义 OpenAI 兼容服务器写入 `getAgentDir()/models.json`（`providers.<id>`），列表只暴露 `hasKey` 布尔、不回读明文；`getAgentDir()` 默认 `~/.pi/agent`，可用 `MCU_PI_AGENT_DIR` 覆盖。提供方状态读取用与会话 binding 分离的只读 `ModelRuntime`（`refreshOnCreate:false`），避免每次 UI 读取新建或发起网络。Pi 会话 ID 属于工作区；DSH 适配层用工作区 ID 与 Pi 会话 ID 共同标识界面会话，避免不同工程中已有的 `desktop-session` 共用消息、标题或草稿缓存。Host 调用仍使用原 ID，既有历史无需迁移。侧栏列出所有已登记工作区的会话摘要并保持工作区顺序；切换只改变活动会话，点击其他工程的历史会先切换 Host。名称取自 Host 索引，时间与空白状态复用 Pi 的只读摘要；旧格式索引可读取，未知时间留空。DSH 新建请求可复用同一工作区的空白会话，产品不展示 Agent preset 选择器。回复期间 queue 与 steer 分别映射为 Pi follow-up 与 steering；Host 订阅 Pi 的 `queue_update` 事件把排队文本镜像为带稳定 id 的队列（id 由通道+文本+同文本序号确定性派生，重投后不变），经 `coding.queue` 暴露给 DSH 队列条，并由 transport 投影为 `inbox.next-turn` 行、按文本对齐客户端提交 `requestId` 作为 `source.rpcId`，使“发送中…”回声在真实队列行出现时退役。队列条的编辑/删除/插话（DSH `session/updateQueue`）经 Host `updateQueue` 落到 Pi：删除/编辑用 `clearQueue` 排空后按原通道与顺序重投（编辑替换文本、插话改投 steering 且仅运行中可用），错误码 `session/queue-item-not-found`/`session/steer-unavailable` 经 `queueError` 回传前端；重建期间的中间 `queue_update` 不推送给 UI，操作完成时一次性发布目标队列，避免队列条闪现半截状态。算法借鉴 Apache-2.0 的 ThinkRail（见 vendor-provenance THINKRAIL-002），不引入其运行时依赖。权限选择立即持久化到当前会话；运行中降权会取消当前轮次并撤销待审批动作，运行中升权不会扩大当前轮次权限；空闲切换立即重建会话应用新工具集。工作区替换期间屏蔽旧 Host 通知，待新 Host 就绪后统一发布视图。注入式工作区依赖由 pnpm 硬链安装，变更源码后重新构建再启动。

**本地设置页（借鉴 ThinkRail，见 vendor-provenance THINKRAIL-003）**：设置新增「本地设置」分区，包含模型可见性、输入框大小、终端与工作区 MCP 服务器。模型可见性列表来自 `providers.modelCatalog`，隐藏集合写入 `userData/preferences.json` 的 `uiModels.hidden`，只影响选择器目录，当前模型始终保留；输入框大小写入 `uiChat.composerSize`，通过 `--dsh-composer-text-max-height` 立即应用；终端偏好写入 `uiTerminal.shell` / `scrollbackLines`，Main 在创建 PTY 时按 `auto → cmd → powershell → pwsh` 探测默认 shell 并设置 xterm 回滚；环境分组写入 `uiEnvironment.agentDir`，重启 Host 后由 Main 以 `MCU_PI_AGENT_DIR` 注入，模型凭据、models.json、全局 Prompt 模板与提供方设置共用该目录。MCP 管理为工作区 `.mcu-desktop/mcp.json`（`{servers:[...]}`，仅 stdio）：Main 是唯一写入者，Host 启动时经 `MCU_MCP_CONFIG` 读取；保存/删除后需重启 Host 生效，未信任服务器不启动。Prompt 模板由 Main 管理全局 Pi `prompts/` 与项目 `.pi/prompts/` 的 Markdown 文件，DSH `commands/list` 暴露模板名；执行时原文交给 Host，由 Pi 在进入模型前展开参数，Coding 会话启用 Pi prompt templates。

目标和计划状态按 Pi 会话 ID 存于 `.mcu-desktop/config/coding-capabilities.json`；包括尚无消息的会话，重开一律解除目标自动续跑。目标变更绑定当前实例、工作区、会话与 revision；默认最多 50 轮，可设置 1–1000 轮，达到上限转受阻。暂停只解除自动续跑，当前模型或工具轮次继续；暂停后可立即编辑、恢复或清除，无需额外点击停止。恢复重新启用当前 Pi 轮次的自动续跑，不复制正在运行的请求。状态先持久化，工具集在当前轮次结束后刷新；`update_goal` 绑定每次模型请求实际获得的目标版本，变更前的回复不能完成新版本，后续请求可完成当前目标。原版 GoalBar 读取投影与 `goal/activation-changed`。自动续跑通过 Pi 公开 `agent_before_settle` 边界追加隐藏上下文，不另建循环；动态目标约束在原 ResourceLoader 系统提示后追加。`update_goal` 只记录模型报告，兼容 task 的 Verifier 完成语义不变。

原 `/plan` 切换仅在会话空闲时应用，计划工具集只有 `read_file`、`list_files`、`search_files` 与 `exit_plan_mode`。后者要求以一级 Markdown 标题开头，最长 65,536 字符；完整 JSON 参数进入实时投影与 Pi 历史供原版计划卡和侧栏预览读取，不使用普通工具摘要的 16 Ki 字符截断。提交不自动开放写入，用户通过原计划 chip 或 `/plan off` 退出。目标/计划重建工具集时保留已展示 Diff 与撤回备份。

原版日志下载接固定 preload IPC 与系统保存对话框，保存取消关闭弹窗；导出只包含当前会话的 `session.jsonl`、`conversation.md` 和公开 `session.json`，会话摘要过滤为当前会话，原始日志最多 32 MiB。Markdown 附件仅列名称，不打包文件本体；不遍历工作区或导出配置和凭据存储。上下文在异步读取与对话框后重校验；不开放任意网络下载。Markdown 复制沿用 256 Ki 字符的固定剪贴板写入上限，超限明确失败。

启动和退出诊断独立保存在 Electron `userData/logs/desktop-lifecycle.jsonl`（Windows 开发入口默认为 `%APPDATA%/@agent-desktop/desktop/logs/`）。记录主进程启动/退出、关窗与退出确认、Host PID 与退出码、渲染进程退出原因，以及目标操作的受理边界；异常只记类型、代码和调用位置，不记错误正文、目标内容、消息、参数或凭据。同步写入便于追查窗口突然消失，超过 512 KiB 轮换到 `desktop-lifecycle.previous.jsonl`，只保留两份；日志写入失败不影响应用。`dsh-lifecycle.spec.ts` 覆盖重开历史后恢复暂停目标、Host 异常退出及渲染崩溃的分类证据，不能据此宣称已复现任意真实环境闪退。

## 测试与检查

DSH 会话首次发送采用首条用户文字的确定性回退标题（最多 12 个词、48 个 Unicode 码点），附件消息可回退到文件名；这不是额外的模型摘要请求。索引记录自动/用户来源，显式改名固定标题。`session/control` 持续推送元数据变化：本地投影的版本使用 Host view revision，消息日志仍使用自己的顺序游标，所有实时投影基线采用同一版本时钟。历史侧栏缓存仍让位于已连接的实时投影。

权限目录提供 Host 允许的只读、工作区写和完全权限三档模式。空闲切换会重建 Pi 工具集并持久化工作区选择，保留消息和本轮改动备份；`MCU_SANDBOX_MODE=read-only` 是不可提升的启动上限。保留原版 composer 统计栏；Host 投影累计已校验的 provider 用量桶，未知或全零占位不显示，缺少真实计时不推算速度；空会话不显示上下文占用；已有消息时，总量与容量使用 Pi 当前会话数据，容量按所选模型读取。展开面板保留系统提示词、工具定义和对话消息三项，分别按实际请求的系统内容、当前工具 schema 与 Pi 压缩后的消息估算，并保留 `~`；分类估算不替代模型用量锚定的总量。压缩后 Pi 尚未提供新用量时隐藏旧读数，切会话不沿用上一会话数据。不添加独立固定状态浮层；执行权限来自每次命令的执行器元数据，在原命令输出中以独立说明行显示，覆盖运行、停止与历史。欢迎区只隐藏原标题行，保留布局。原始 DSH 源码和 hash 不改，覆盖集中在 `build.mjs`。原版复制按钮经固定 main IPC 写入系统剪贴板，最多 256 Ki 字符，不开放读取通道；更多视图在无折叠项时仍可选择已展示视图。

轨迹的模型区间采用 Pi 消息起始时间和会话条目保存时间，工具区间从模型完成到真实工具结果时间；执行结束通知先于结果落盘时，等待持久化结果再发布完成记录，重载后保持相同区间。统计只展示有时间证据的区间，缺少首 token 采样时 TTFT、解码耗时和速度留空。运行中消息入历史后关联原版提交请求 ID，清理对应的排队和引导回显。

测试按当前行为组织：纯逻辑与协议测试、真实 Pi + Host + 文件/进程集成、Electron E2E、独立产物冒烟。可控 provider 只代替外部模型网络，真实会话、工具、磁盘、权限和退出码仍实际执行。保留有独立故障价值的负向用例；不保留包名占位、源码字符串自检或重复演示夹具测试。兼容 task 的防假成功、权限、取消和恢复回归仍有效。

本地开发的执行策略见[AGENTS.md](../AGENTS.md#路径与检查)：代码改动必须运行覆盖改动的单元测试；桌面 E2E、CDP 自测、安装包 E2E 及真实窗口冒烟仅在用户明确要求时运行，普通开发和验收不自动触发。下面保留桌面测试的使用说明，供用户要求后按范围执行。

| 改动面 | 必需检查 |
|---|---|
| TypeScript / 构建配置 | `pnpm lint`、`pnpm typecheck`、`pnpm test` |
| 入口 / 包结构 | `pnpm build`；涉及 DSH 再跑 `pnpm desktop:dsh:build` |
| 依赖 / 包边界 | `pnpm verify:boundaries`、`pnpm verify:workspace-deps` |
| 移植源码 / 来源 | `pnpm verify:vendor`、来源 hash 核验；涉及前端再跑 `pnpm desktop:dsh:build`，桌面冒烟仅在用户明确要求时运行 |
| 文档 / 技能 / 入口 | `pnpm verify:docs` |
| Electron / preload / Host 连接 / 界面 | 相关单元测试、类型检查与构建；指定 `dsh-*.spec.ts`、旧兼容 UI 和完整 `pnpm test:e2e` 均仅在用户明确要求时运行 |
| Windows 打包 | `pnpm desktop:pack:win`；`pnpm test:e2e:packaged` 仅在用户明确要求时运行 |
| 凭据 / 提交内容 | `pnpm verify:secrets`、`git diff --check` |

`pnpm test:coverage` 维护核心包的覆盖阈值；不以测试数量或覆盖率替代可观察行为。门禁修改需验证负向控制确实失败。task 完成路径修改需运行 `mcu-verifier-change` 工作流，假成功必须被拒绝；本轮结束和任务验收必须保持区分。

用户明确要求桌面测试后，可用 Playwright `_electron` 驱动真实 Electron + utilityProcess Host + 可控 Pi provider，在无人工点击下断言界面行为（见 `dsh-queue-dock.spec.ts` 的真实排队条删除/插话断言）。分批运行步骤与每批覆盖见 [apps/desktop/e2e/README.md](../apps/desktop/e2e/README.md)。E2E 是独立命令 `pnpm test:e2e`（不在 `pnpm test` 内），需先 `pnpm build` 与 `pnpm desktop:dsh:build`，且**必须在真实图形桌面会话运行**：Electron 子进程要能开窗，沙箱或 CI 若设了 `ELECTRON_RUN_AS_NODE=1`（会被 Playwright 子进程继承）必须清掉，否则 `electron.launch()` 起不了窗口、`firstWindow` 超时。若执行环境禁止 `child_process` 的 stdio 管道捕获，Playwright 可能挂在 launch，需使用支持的桌面环境。`pnpm test:cdp`（`scripts/cdp-smoke.mjs`）用原生 CDP over WebSocket 直连真实窗口，同样仅在用户明确要求时运行；它接本机真实模型，只适合 UI/投影断言，不替代可控 provider 的功能验收。

`dsh-desktop-ui.spec.ts` 覆盖原版界面中的拒绝不执行、失败测试、真实编辑与 Diff、复测通过、历史恢复，以及当前用户权限的一次审批、普通 `node --test`、命令退出前的实时输出、停止后内容保留和重开。`coding-compaction.test.ts` 经默认 Coding 服务和 Pi 默认阈值自动压缩或公开手动入口压缩，再继续修改、批准原测试、独立读盘与复测，检查摘要进入模型上下文、目标保留与工具无重放，不调用 Pi 私有压缩方法。

`dsh-composer-capabilities.spec.ts` 从原版“＋”菜单验证七项入口、权限往返、模型选择、计划提交与全文预览、目标开始/暂停/编辑/恢复/完成、重开恢复与清除，以及日志实际保存、独立解压、Markdown 复制和保存取消；同时保留消息反馈并检查最小窗口。Host 回归另验证目标轮次上限、暂停不续跑、目标/计划的会话隔离、计划写入拒绝和 Diff 备份保留。外部模型由可控 Pi provider 代替，这些回归不替代 COD-18。

`dsh-coding-live.spec.ts` 是显式启用的真实 Command Go 验收：仅通过进程环境传入 `COMMAND_GO_API_KEY`，运行 `pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts --grep "Command Go DeepSeek"`。双技术栈用例使用隔离的 TypeScript/Node 与 Python 工程，冻结测试和配置，真实模型诊断受控缺陷、实现跨文件需求；独立驱动只批准原测试命令，核对磁盘、Git Diff、退出码、工具与审批记录并保存截图。它们是可重复的受控项目验收，不是发现仓库新缺陷；Python 需可执行环境，`MCU_LIVE_PYTHON` 可指定绝对路径。另有真实路径校验源码用例：当前源码已修复时仅跳过该历史场景，可用 `MCU_LIVE_BASELINE_SOURCE` 显式重放；不影响双技术栈用例。密钥不进入测试文件和证据。

门禁负向控制使用仓库外临时目录，在其工作目录调用仓库的 `tsx` 和检查脚本：有效公开清单应退出 0，缺主文档、缺文件、死链接/锚点、私有路径（含编码、大小写、`.env*`、嵌套运行目录）、重复清单及第三份主文档应退出 1。来源门禁用合成来源条目与许可文件验证：缺目标、来源头或许可、错误提交、过期 Markdown 视图、重复 ID 均应失败。DSH 普通构建的来源负向控制在独立 Node 子进程中临时拦截 `fs.readFileSync`，只给一个清单输入追加合成字节，再导入真实 `build.mjs`：必须抛出 hash 不匹配，既有 `build.json` 不变；不修改磁盘上的 vendor 文件。不得为验证读取真实私有资料或使用真实密钥。

`dsh-branding.test.ts` 核对八语言实际导出字典与内部标识保留；`dsh-terminal-presentation.test.ts` 将适配输出交给原版终端卡模型，验证非零或未知退出码仍显示失败。命令已执行而非零退出属于终端结果，适配层保留 `isError: false`，由原版 `terminalFailed` 与退出码胶囊呈现失败；拒绝、超时、取消等执行错误沿用错误路径，不能仅凭 `isError` 判断命令成功。

工作区依赖门禁按 npm 包名归属检查子路径导入；临时夹具声明所属包时应退出 0，删除声明后应退出 1。`dsh-workspace-history.spec.ts` 覆盖已有历史的双工程冷启动、跨工程新建、原列表保留、直接打开非活动工程历史、重载与实际摘要时间。

`dsh-alignment-controls.spec.ts` 检查三档权限的确认/取消、原版推理 Default、反馈保存/恢复/撤回、消息计费与 composer 统计栏、分支截止与原历史、顶部视图与应用入口，以及统计表在常规和最小窗口中的数值完整性、步骤标签不重叠和横向滚动；执行使用可控 provider，不代替真实模型验收。`dsh-running-conversation.spec.ts` 验证回复中改变完全权限、steer 先于 follow-up 进入真实 Pi、提交回显清理、时间线区间重载一致和权限重启恢复。`dsh-queue-dock.spec.ts` 在第一轮挂起时连发三条排队消息，断言原版队列条出现（非「发送中」回声）、Host 队列镜像可见，并真实点击删除（该消息不进入历史）与插话（转 steering 通道、先于 follow-up 送达 Pi）。`dsh-session-chrome.spec.ts` 通过真实 Electron/Host 检查首条消息命名、原版菜单手动改名与重启后历史、权限往返、模型菜单、欢迎占位及原布局，检查 1024×768 与最小 860×560 窗口。与 `dsh-desktop-ui.spec.ts`、`dsh-workspace-history.spec.ts`、`dsh-terminal.spec.ts` 一起运行可覆盖当前 DSH 交互回归；使用可控 provider，不等同于新的真实模型验收。

CI 的 `static` 检查格式、类型、依赖、来源、文档、凭据；`test` 与 `build` 在 Ubuntu / Windows 运行，build 同时构建 DSH 并在 **Windows** 上增量跑队列条 CDP e2e（`dsh-queue-dock.spec.ts`，Windows runner 带交互桌面；Ubuntu 无图形会话跳过）。此处描述现有 CI 配置，不作为本地自动运行桌面测试的要求；本地遵守 AGENTS 的显式请求规则。已通过的检查仅在新变更影响结果时重跑。

## 文档与仓库维护

只维护两份主文档：`product.md` 管需求与验收，本文管工程事实。根 README 是简短入口，AGENTS 是常驻规则索引，技能只写可复用操作；许可、来源记录和 GitHub 治理入口独立保留。不再增加阶段计划、修订覆盖链、评审台账、PoC 证据集或逐包重复 README。历史查 Git。

中文为主，一段一个物理行，一个事实只写一处，其他位置链接；状态变化直接更新当前事实。`docs/public-manifest.json` 列明公开文件，文档门禁检查必需入口、文件/锚点链接和私有路径边界，技能也纳入校验。根 AGENTS 不超过 150 行。

提交与 PR 规则见 [CONTRIBUTING.md](../CONTRIBUTING.md)。分支使用 `feat/`、`fix/`、`docs/`、`chore/`；远端启用后 PR 引用同仓库 Issue，通过 required checks 并至少一名 human approval，禁止直接 push main，Agent 不批准自身交付。
