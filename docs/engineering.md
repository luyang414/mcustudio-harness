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

Electron main 管理窗口、系统目录选择、Host 生命周期和 IPC 校验。renderer 无 Node、文件系统、任意 IPC 或直连模型网络权限。独立 Host 执行模型与工具，前端通过统一客户端适配接收状态与动作结果。DSH 模式的 Windows 主窗口使用 40 DIP 自绘标题栏（`titleBarStyle: hidden` + `titleBarOverlay`），preload 在 DSH `data-shell-overlay` 挂载后放置本地化「应用」「编辑」入口，菜单由 main 原生 `Menu.popup` 弹出；编辑菜单向当前焦点编辑器发送撤销/重做/剪切/复制/粘贴/删除/全选按键，窗口按钮和标题栏颜色由 DSH AppFrame 与 renderer 测量结果同步。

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

原版 DSH 上下文仪表读取当前 Pi 会话的估算值；压缩后读数未知时隐藏，直到收到可计算的新回复。`/compact` 只在空闲会话调用 Pi 压缩，原始历史仍可查看；压缩期间不接受并发会话变更。Coding 不覆盖 Pi 自动压缩默认值（启用、预留 16384 tokens、保留最近 20000 tokens，阈值结合当前模型上下文窗口计算）——源码不传 `spec.compaction`，实际阈值取决于 `getAgentDir()/settings.json` 现状；若该文件写入 `enabled:false`，自动压缩会被关闭，「不覆盖」不等于「保证启用」。工程规则、本地 Skill 由 DefaultResourceLoader 加载。成功压缩在 Pi 会话文件追加 `compaction`，语义事件 `context.compacted.summaryRef` 指向该条目；取消或失败不产生成功事件。

当前 Pi 固定为 1.5.0，根开发依赖与 `runtime-pi` 生产依赖版本一致。适配依赖 `context_with_system` 重建动态系统提示、`tool_call` 绑定审批、`agent_before_settle` 执行兼容 task 验证，`agent_settled` 通知空闲；后者与 `agent_before_settle` 不是替代关系。升级前核对目标版本的事件类型与时序、ModelRuntime、资源加载、用量桶及压缩签名，运行 runtime-pi、Coding 和 task 回归与 DSH Electron 测试，不能根据参考项目使用了另一事件就断言旧事件已移除或只改版本号。

基础 Coding 组合根不装配 ProposalStore / ApprovalService / Verifier；兼容 task 的完成语义见[完成语义](product.md#完成语义)。恢复只读历史，不重新执行未知副作用。模型、会话、工具、工作区状态必须按当前实例和会话投影，迟到结果不得污染新会话。

## DSH 复用边界

从原 `index.html` 与注册图构建当前保留的整个客户端，保留 store、slots、locale、shortcuts、CSS、懒加载、只读文件/文档预览、文档 worker 和必要客户端注册；代码写入由 Agent 工具完成，不提供独立代码编辑器。当前构建输入记录在 `vendor/dsh-frontend/manifest.json`；`build.mjs` 在普通构建写入产物前也强制核验全部来源 SHA-256。构建覆盖中的 `branding.mjs` 统一替换八种语言的产品文案、模型服务和凭据帮助，不修改原始字典、内部 ID、实际模型名或许可。未接本地能力的 Session Log 上传设置从注册图裁掉。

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

Coding 的 `list_files` 最多返回 1000 项并显式标记截断；`delete_file` 支持文件或空目录，拒绝工作区根目录及非空目录，空目录撤回保留类型并检查并发冲突。Coding 的 `find_files` 使用受控 `rg --files` 做路径 glob，`search_files` 使用 `rg --json` 做内容搜索，支持 glob、context、limit 和大小写；结果区分完整、不完整、不可用、失败和取消，无匹配不伪造剩余数量。旧会话搜索仍保留原有 16 MiB/4000 项/1 MiB 单文件边界。`todo_write` 接受完整替换列表（最多 100 项，内容去空白后 1–500 字符，标题唯一，状态为 pending / in_progress / completed），仅实施模式注册；成功写入另存为 Pi 自定义条目 `desktop.todos`，Host 只从该条目恢复 `CodingView.todos`，**不从助手参数回退**，避免把拒绝、取消或复用 ID 的调用误判为成功。只有成功执行的 `todo_write` 才更新清单；压缩摘要未逐项保留清单时，从同一份 `desktop.todos` 元数据补回 8 KiB 有界清单，超限时由只读 `todo_read` 读取完整清单再更新。任务清单续接独立于 `MCU_CODING_SKILL_CARRYOVER`，Skill 正文续接开关不影响清单。

Coding 系统提示词由 [coding-system-prompt.ts](../apps/agent-host/src/coding-system-prompt.ts) 按 DSH 的分段职责组装：身份、工具操作、证据与交流要求；只读和计划模式省略写入与执行指引。实施模式要求用 `todo_write` 跟踪多步工作，传入完整列表并保持顺序执行至多一个进行中项；计划模式不暴露该工具，计划正文只走 `exit_plan_mode`。[coding-resources.ts](../packages/runtime-pi/src/coding-resources.ts) 通过 Pi `DefaultResourceLoader` 和 `before_agent_start` 形成四类上下文：`project_context` 保存项目指令；`runtime_context` 保存平台、工作区、模型和本轮有效权限；`skills` 保存实际目录的摘要；`time_context` 保存 UTC 时间、本机时区与本地时间。时间在新一轮用户请求时采样，长轮次工具完成后每隔至少 10 分钟追加一条 Pi 隐藏时间消息，不逐步骤改动静态前缀。Pi 的分段系统消息与边界条目负责落盘、恢复和压缩，不另建消息真源。桌面从 Pi 已记录的系统分段和隐藏时间消息提取 `contextInjections`，在相邻真实消息前投影为 DSH 原版上下文节点，保留增量修改及清除记录；实时 journal 与历史分页共用此投影，不将这些节点计作用户输入或模型步骤。来源结构通过 Pi 非模型 custom 条目记录，包含指令文件变更、技能目录条目、环境与时间分节；它不作为额外系统提示发送给模型。实时与只读历史共用同一归一化函数，旧日志缺少来源时保留通用展示。显式 Pi 技能展开投影为独立 `skill-invocation` 上下文，模型 `read_skill` 的 details 区分正文与引用；没有调用记录不能推断正文已加载。运行中提升权限不提前改变有效权限，下一轮重建工具集后生效；目标与计划按请求的当前状态追加，上下文不替代工具端授权。

Pi 继续管理 `.pi` / `.agents` 技能发现、去重、诊断和 Prompt 模板。参考 ThinkRail 的 Pi 扩展，在现有目录后补充项目与用户的 `.claude/skills`、`.codex/skills`（用户 Codex 目录尊重 `CODEX_HOME`），保留 Pi 原生同名优先级。Coding Host 默认不允许项目规则、项目系统附加提示或项目 Skill 自动进入模型上下文。用户审阅文件后，可在工作区外的 `MCU_PREFERENCE_DIR/project-resource-grants.json` 配置 `{"workspaces":[{"root":"<解析后的工作区绝对路径>","files":[{"path":"AGENTS.md","sha256":"<小写 SHA-256>"}]}]}`；桌面启动时 `MCU_PREFERENCE_DIR` 由 Main 指向 Electron `userData`。`path` 使用工作区相对路径，散列可用 PowerShell `(Get-FileHash -Algorithm SHA256 -LiteralPath <文件>).Hash.ToLowerInvariant()` 获取。文件缺失、格式错误、内容变更或删去授权都会使对应准入失效，权限档位不会授予资源信任；全局目录里指回工作区的链接仍按项目资源检查。新增授权后空闲刷新或重开会话；撤权停止后续注入和读取，不追溯删除 Pi 已保存的历史。

工程指令从根目录开始，只在当前轮受控工具结果提供可信路径后加入触及目录及祖先的已授权规则：`read_file` / `list_files` 取 `details.path`，`find_files` 取 `details.paths`，`search_files` 取工具侧从 `rg --json` 保留的有界去重 `details.matchedPaths`（不从显示正文解析，单次最多 64 条，累计目录上限 128）。`exec_command` 与 MCP 自由文本不是可信路径来源。钩子仍是 Pi `turn_end` 观察、下一次 `context_with_system` 生效，同轮下一次请求即可见新规则。每次请求重算版本与准入，按目录去重并保留 `AGENTS.override.md` 覆盖语义，规则和系统附加提示共用 64 KiB 字节预算。目录来源变更单独记录；历史工具结果不重新触发规则。

技能摘要写入 `skills` 段；按上下文窗口估算预算并整条省略，目录明确写出省略数量与 `skill_search` / `read_skill` 重读途径，不静默丢弃唯一入口；完整准入目录仍可通过 `skill_search(query, limit)` 按关键词查找，最多返回 8 项名称和描述（BM25 需先有召回数据再评估）。模型用 `read_skill(name, path?, offset?, limit?)` 读正文或同目录文本引用：重校验准入、版本和路径，拒绝 `..`、绝对引用、符号链接越界、二进制和超过 1 MiB 的文件；单次最多 2000 行、64 KiB 字符，截断明确提示。`disable-model-invocation` 技能只在显式 `/skill:name` 调用后可读。压缩后只续接当前分支中确实完整载入、版本仍匹配且不在保留段的正文，另限 8 KiB；超出预算的正文不再静默跳过，而是追加一条明确要求用 `read_skill` 重读的省略提示；不重新执行历史工具。设 `MCU_CODING_SKILL_CATALOG_BUDGET=0` 或 `MCU_CODING_SKILL_CARRYOVER=0` 可分别关闭目录裁剪和正文续接，准入检查仍执行。

提示词约束仓库分析优先查索引和专项文档，再核对实际源码及具体例子，遇到明确未解疑点才扩大调查；文档不单独证明当前行为。含糊的“继续”沿用既定目标，重大扩展先说明并在授权不清时澄清；长任务持续报告进度，最终结果明确失败门禁，不以通过子集替代整体通过。`coding-resources.test.ts` 通过真实 Pi 和离线 provider 检查模型请求、技能读取/越界、刷新恢复及时间落盘；模型检索质量和效率改善仍需另行复测，单元测试不证明模型一定遵守策略。

Coding 显式无隔离命令允许可信 PATH 内或绝对路径的可执行文件及内联脚本参数；仅在 `danger-full-access` 且持有匹配的一次性授权时放开命令白名单和参数策略，工作区命令与兼容 task 的预检仍保持限制，命令 cwd 仍在工作区内。Python 子进程在策略回退、Windows ACL 与当前用户三条执行路径均设置 `PYTHONUTF8=1`、`PYTHONIOENCODING=utf-8`，与 stdout / stderr 的增量 UTF-8 解码一致；不对任意工具的自定义编码作推断转换。

DSH 文件浏览单目录最多 1000 项，UTF-8 预览最多 512 KiB、每页最多 1000 行，完整文件与字节窗口最多 2 MiB。切工作区/会话、关闭预览或取消时释放请求与轮询；只读入口不注册写工具。

原版 `@` 菜单使用当前工作区的相对路径候选，支持按文件名查找、目录下钻及带空格的路径。候选最多 50 项；递归查找最多扫描 128 个目录、8000 个目录项，跳过依赖目录 `node_modules` 的递归遍历。保护路径与联接不进入候选，过期请求不返回给界面。引用发送路径文字，模型可按需读取；文件内容不随引用自动附加。

原版附件接收文件选择、拖放或粘贴提供的字节，经本地 IPC 暂存，不读取 renderer 指定的磁盘路径。收据绑定当前 Host、工作区及会话，只能提交一次；切换会话或 Host 后需重新添加未发送的附件。草稿保留最多 15 分钟、16 项及 8 MiB，超限淘汰最早的草稿。每条消息最多 4 个附件；有效 UTF-8 文本单个 32 KiB、合计 64 KiB，PNG/JPEG/WebP/GIF 单个 2 MiB、合计 4 MiB，单边最多 4096 像素且总像素最多 1200 万。图片经 Pi 解码并按 Pi 的规则缩放，模型不支持时原版附件卡明确提示。提交内容随 Pi 会话写盘，历史只投影文件卡和图片引用；图片预览按当前会话按需读回。

兼容 Coding 入口的路径附件仅接受工作区内可见文件，图片最多 4 张、单张 5 MiB；文本只附加前 128 Ki 字符，二进制和读取失败以文字说明。此旧入口不使用 DSH 字节收据与上传限额，不作为默认附件验收路径。

DSH 本地 Host 默认 `workspace-write`，显式设置 `MCU_SANDBOX_MODE=read-only` 时仅注册读取工具；三档权限可在原版菜单选择，完全权限需原版风险确认；启用后命令直接以当前用户权限运行，无 OS 文件隔离且无需逐次审批，文件编辑工具仍受工作区边界限制。Coding Host 根据本轮生效的权限自动签发绑定实际参数和绝对执行路径的一次性授权；执行端仍校验授权、取消与消费状态。工作区模式及临时申请当前用户权限仍需逐次确认，兼容 task 审批不变。启动环境不自动提升为完全权限；权限按会话保存，一个会话切档不影响同工作区其它会话，新会话默认取用户偏好 `defaultPermissionMode`（设置页「默认权限」行写入，完全权限设置为一次显式风险确认，`MCU_SANDBOX_MODE=read-only` 始终是不可提升上限）。旧工作区 `permissions.json` 只做一次安全方向迁移：`read-only` 落到当时已存在的会话，`danger-full-access` 不继承并提示用户重新启用。显示名映射只用于复用原工具卡，执行仍使用 Host 原工具名与结构化参数。Diff 来自写入时的完整前后快照（合计上限 256 Ki 字符，过大或二进制时明确省略）；命令输出和退出码来自执行器，未知退出码不推断为 0。stdout / stderr 经增量 UTF-8 解码、Pi 工具更新和最多约每 50ms 一次的 Host 更新，在原版 BashRow 中实时展示；运行时没有退出码。进度只存在当前 Host、工作区、会话和轮次的暂态数据中，最终结果单次入历史；停止后保存已收到内容与取消状态，重开不重放命令。原审批卡经 Remote waterfall 回传一次性决定，绑定 Host、工作区、会话、轮次、Run 与审批 ID；通道取消、切换和过期结果不能触发执行。

命令默认超时 30000 ms，`exec_command.timeoutMs` 可逐次设置为 1–600000 的整数；Host 描述与执行端共同校验，审批展示实际执行时限并绑定完整参数，覆盖只影响该次调用，ACL、当前用户与兼容执行路径均保留取消和清理。`command` 只填可执行文件，参数放在 `args` 数组；把整条 shell 命令放入 `command` 时会给出格式提示。

`edit_file` 只容忍 CRLF/LF 的区别，不忽略空格或缩进；归一化后仍须唯一匹配。仅替换匹配区域，新增行沿用该区域或文件原有换行，未改区域保持原样。

命令输出先按当前会话保存到私有状态目录，保存成功才向模型提供首尾预览、省略数量和 `read_output` 指引；完整捕获 stdout / stderr 同时保留在 Pi 工具结果 details，持久化失败则返回完整内联结果及失败提示。`read_output(toolCallId, offset, limit)` 按 Unicode 码点连续读取 stdout 后的 stderr；每页除 `limit` 上限外还按**最终可见 UTF-8 字节预算 24 KiB** 分页（命令与 MCP 共用），并按消毒后的字节数反算本页大小，`nextOffset` 跟随本页实际返回的文本，不会跳过正文。回读正文作为外部数据复用 `wrapUntrusted` 来源保护（只包裹 `text` 字段，`offset` / `nextOffset` / `totalCharacters` 等分页元数据保持可信），`available_skills`、`mcu-status` 等保留标记在回读时同样被消毒；返回流边界、总量和下一偏移。同一会话重开可取回持久输出，其他会话不能按同一调用 ID 读取。内存缓存最多 100 条、总量目标 4 MiB，淘汰后可回读磁盘；单个持久 JSON 限 32 MiB，写入使用哈希会话/调用名及排他临时文件，读写拒绝符号链接。Windows 文件权限仍受现有 ACL partial 边界约束。执行器默认对 stdout / stderr 各保留最多 64 KiB（Windows 按字节，兼容执行路径按字符截断），超限丢弃部分无法恢复；它与预览截断分别标明。Coding 的 MCP 文本结果超过 24 KiB 时先按会话保存完整正文（复用 `CommandOutputStore` 的兼容字段，不改 `CommandOutputEntry` 结构）；小结果保持原有逐块返回，只有超阈值才合并为一个有界预览块。只有保存成功才向模型提供首尾预览、省略数量与 `read_output` 指引；保存失败时把失败原因与「无回读记录、内联正文可能被截断」的提示放在**模型正文开头**，确保截断前可见，同时保留完整内联结果。预览 head/tail 各 8 KiB 且续读指引用纯文本，跨会话按 `toolCallId` 读取被拒绝。保存一次有界结果不能恢复未捕获的部分，`read_file` 的原生续读与 `find_files` / `search_files` 的结果上限保持原样。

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

首次启动若 `~/.pi/agent/auth.json` 里还没有任何可用凭据，会话显示“未配置模型”，进入“设置 → 提供方”为某个 provider（如 Command Code Go、DeepSeek）保存 API Key 即可；密钥由 Pi 写入 `auth.json`，不回填、不落 renderer 快照。**默认模型按用户级记忆**：在会话模型菜单选择模型或推理等级时，Electron Main 把完整选择写入 `userData/preferences.json` 的 `defaultModelSelection`（最近一次选择即默认，跨工作区共享）；会话自己的 v2 记录优先于全局默认。未显式指定 `MCU_SESSION_ID` 时，Main 按工作区 `.mcu-desktop/config/sessions.json` 的 `updatedAt` 恢复最近更新的历史会话；新工作区或无索引时回落到 `desktop-session`。DSH renderer 会把会话选择持久化到 `dsh.sessions.current`；preload 启动时通过同步 IPC 从 Main 取已登记工作区中最新的**非空**历史会话，并写回该 localStorage 键，避免上次遗留的空 `desktop-session` 选择遮蔽全部历史。旧工作区 `.mcu-desktop/config/model.json` 作为兼容缓存：只在全局默认缺失时读取其路由，且不读取其中的 `reasoningEffort`；全局默认缺失时从 Pi 真实 provider 目录按偏好挑选（优先 DeepSeek / Command Go 家的模型）。composer 的模型菜单可随时切换 provider/模型与推理等级。仍可用进程环境显式指定单模型（`MCU_MODEL_PROVIDER`/`MCU_MODEL_ID`/`MCU_MODEL_BASE_URL`/`MCU_MODEL_API_KEY`/`MCU_MODEL_API`）。可用 `MCU_WORKSPACE_ROOT` 指定初始工程。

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

Coding 的 `find_files`/`search_files` 使用受控 `rg`；`MCU_RG_PATH` 可指定绝对可执行路径，未设置时从 Host PATH 解析，缺失时工具返回 `unavailable` 而不是成功空结果。工作区状态在 `.mcu-desktop/`，消息由 Pi 会话文件持久化，旧版模型非敏感配置（仅迁移用）与会话索引分别保存；权限按会话记录在 `.mcu-desktop/config/coding-capabilities.json` 的 `permissionMode`，新会话默认权限在 Electron `userData/preferences.json` 的 `defaultPermissionMode`（Main 是唯一写入者，Host 只读）；语言、主题、字号/字体与 Enter 行为同样存于该 `preferences.json`，由设置页写入并即时生效。**提供方（provider）设置改用 Pi 原生目录**：凭据写入 `getAgentDir()/auth.json`（经 Pi `ModelRuntime.login`，密钥不进入 renderer 快照或日志），自定义 OpenAI 兼容服务器写入 `getAgentDir()/models.json`（`providers.<id>`），列表只暴露 `hasKey` 布尔、不回读明文；`getAgentDir()` 默认 `~/.pi/agent`，可用 `MCU_PI_AGENT_DIR` 覆盖。提供方状态读取用与会话 binding 分离的只读 `ModelRuntime`（`refreshOnCreate:false`），避免每次 UI 读取新建或发起网络。Pi 会话 ID 属于工作区；DSH 适配层用工作区 ID 与 Pi 会话 ID 共同标识界面会话，避免不同工程中已有的 `desktop-session` 共用消息、标题或草稿缓存。Host 调用仍使用原 ID，既有历史无需迁移。侧栏列出所有已登记工作区的会话摘要并保持工作区顺序；切换只改变活动会话，点击其他工程的历史会先切换 Host。名称取自 Host 索引，时间与空白状态复用 Pi 的只读摘要；旧格式索引可读取，未知时间留空。DSH 新建请求可复用同一工作区的空白会话，产品不展示 Agent preset 选择器。

Coding 桌面提交以 Pi 会话 ID 和 `requestId` 绑定原提交正文、附件回执与投递方式。Host 先将受理记录与有界资产写入 `.mcu-desktop/submissions/`，再投递；用 Pi 用户条目内的提交标记对账，标记不发送给模型。前端凭同一个 ID 清除对应回显；同 ID 重试只确认原受理，异内容拒绝，同文不同 ID 各自处理。只有不支持回执协议的旧 Host 才按文本对齐兼容回显。兼容 `desktop:prompt` 入口保持原有 `text / attachments` 参数，不生成也不透传 `requestId`：兼容界面尚无实际生成与复用 ID 的调用方，DSH 主链的幂等已足够；此前为该入口扩展幂等曾导致附件丢失，已撤回。

忙时排队由 Host 在下一轮投递完整输入，消费前重验附件；资产失效、损坏或重启后无法对账时显示待处理项，确认绑定恢复版本，不自动重投或降级成纯文本。原正文仅在资产仍可验证时可复制。每会话最多 16 条未处理提交、1024 条回执；已处理回执保留 7 天，资产有效期 15 分钟。`MCU_CODING_ATTACHMENT_QUEUE=0` 停用忙时附件排队。运行中的纯文本插话仍使用 Pi steering；带附件的插话明确拒绝（`attachment-steer-unavailable`，草稿保留），排队发送则作为下一轮的 durable 队列项交付完整输入并在消费前重验；状态由现有 mode、错误码与真实队列投影表达，未新增 `delivery` 字段（原版 `Session.prompt` 不消费它，新增字段未形成用户收益，已简化撤回）。不会静默把插话改成交付到下一轮。未投递的 Host 排队项可编辑、删除和改为插话，已交给 Pi 的插话不可逐条修改；旧队列仍保留兼容重建流程（见 vendor-provenance THINKRAIL-002）。

权限选择立即持久化到当前会话；运行中降权会取消当前轮次并撤销待审批动作，运行中升权不会扩大当前轮次权限；空闲切换立即重建会话应用新工具集。工作区替换期间屏蔽旧 Host 通知，待新 Host 就绪后统一发布视图。注入式工作区依赖由 pnpm 硬链安装，变更源码后重新构建再启动。

**设置分区（借鉴 ThinkRail，见 vendor-provenance THINKRAIL-003/004/005/006）**：设置按模块拆分为「模型设置」「会话」「终端」「环境」「Prompt 模板」「MCP 服务器」「通知」七个独立分区，不再把所有能力挤在一个「本地设置」页；主题、字体、语言和 Enter 行为继续由 DSH 通用设置提供，不重复产品设置页。所有产品设置页复用 DSH 通用设置的 SettingsRow 节奏（标题/说明在左、36px 输入/选择控件在右、操作按钮使用 28px 紧凑规格、整行 hairline 分隔），表单使用 DSH Button、SegmentedControl、Switch 等 primitives，不另造视觉层级。通知写入 `uiNotifications`；renderer 按当前活动会话的最终 `settlement` 发送本轮通知，区分正常结束、失败、截断和取消；同轮不重复通知，旧快照仅报告会话结束。新增 `pending` 审批仍单独通知；renderer 只把事件发给 Main；Main 以 Electron 原生 `Notification` 展示，窗口在前台时抑制，点击通知恢复并聚焦窗口，开发与打包共用 `app.setAppUserModelId('cn.mcustudio.harness')`。通知只覆盖当前活动会话，不提供跨会话通知中心。模型设置页同时提供可见性与上下文窗口覆盖；覆盖只作用于 ModelBinding 的运行时 contextWindow，不写回 Pi 的 models.json。模型可见性列表来自 `providers.modelCatalog`，隐藏集合写入 `userData/preferences.json` 的 `uiModels.hidden`，只影响选择器目录，当前模型始终保留；输入框大小写入 `uiChat.composerSize`，通过 `--dsh-composer-text-max-height` 立即应用；终端偏好写入 `uiTerminal.shell` / `scrollbackLines`，Main 在创建 PTY 时按 `auto → cmd → powershell → pwsh` 探测默认 shell 并设置 xterm 回滚；环境分组写入 `uiEnvironment.agentDir`，重启 Host 后由 Main 以 `MCU_PI_AGENT_DIR` 注入，模型凭据、models.json、全局 Prompt 模板与提供方设置共用该目录。MCP 管理为工作区 `.mcu-desktop/mcp.json`（`{servers:[...]}`，仅 stdio）：Main 是唯一写入者，Host 启动时经 `MCU_MCP_CONFIG` 读取；保存/删除后需重启 Host 生效，未信任服务器不启动。Prompt 模板由 Main 管理全局 Pi `prompts/` 与项目 `.pi/prompts/` 的 Markdown 文件，DSH `commands/list` 暴露模板名；执行时原文交给 Host，由 Pi 在进入模型前展开参数，Coding 会话启用 Pi prompt templates。

目标和计划状态按 Pi 会话 ID 存于 `.mcu-desktop/config/coding-capabilities.json`；包括尚无消息的会话，重开一律解除目标自动续跑。目标变更绑定当前实例、工作区、会话与 revision；默认最多 50 轮，可设置 1–1000 轮，达到上限转受阻。暂停只解除自动续跑，当前模型或工具轮次继续；暂停后可立即编辑、恢复或清除，无需额外点击停止。恢复重新启用当前 Pi 轮次的自动续跑，不复制正在运行的请求。状态先持久化，工具集在当前轮次结束后刷新；`update_goal` 绑定每次模型请求实际获得的目标版本，变更前的回复不能完成新版本，后续请求可完成当前目标。原版 GoalBar 读取投影与 `goal/activation-changed`。自动续跑通过 Pi 公开 `agent_before_settle` 边界追加隐藏上下文，不另建循环；动态目标约束在原 ResourceLoader 系统提示后追加。`update_goal` 只记录模型报告，兼容 task 的 Verifier 完成语义不变。

原 `/plan` 切换仅在会话空闲时应用。只读和计划均排除文件写入、命令、目标写状态与 MCP 工具；计划可用受控的读取、检索、答问和 `exit_plan_mode`。后者要求以一级 Markdown 标题开头，最长 65,536 字符；完整 JSON 参数保存在 Pi 历史。超过 journal 预览预算的计划可从聊天或轨迹的「查看完整内容」按页读取原始参数；原计划卡仍受预览预算限制。提交不自动开放写入，用户通过原计划 chip 或 `/plan off` 退出。目标/计划重建工具集时保留已展示 Diff 与撤回备份。

原版日志下载接固定 preload IPC 与系统保存对话框，保存取消关闭弹窗；导出只包含当前会话的 `session.jsonl`、`conversation.md` 和公开 `session.json`，会话摘要过滤为当前会话，原始日志最多 32 MiB。Markdown 附件仅列名称，不打包文件本体；不遍历工作区或导出配置和凭据存储。上下文在异步读取与对话框后重校验；不开放任意网络下载。Markdown 复制沿用 256 Ki 字符的固定剪贴板写入上限，超限明确失败。

启动和退出诊断独立保存在 Electron `userData/logs/desktop-lifecycle.jsonl`（Windows 开发入口默认为 `%APPDATA%/@agent-desktop/desktop/logs/`）。记录主进程启动/退出、关窗与退出确认、Host PID 与退出码、渲染进程退出原因，以及目标操作的受理边界；异常只记类型、代码和调用位置，不记错误正文、目标内容、消息、参数或凭据。同步写入便于追查窗口突然消失，超过 512 KiB 轮换到 `desktop-lifecycle.previous.jsonl`，只保留两份；日志写入失败不影响应用。`dsh-lifecycle.spec.ts` 覆盖重开历史后恢复暂停目标、Host 异常退出及渲染崩溃的分类证据，不能据此宣称已复现任意真实环境闪退。

## Coding 能力补齐方案

本节是[待补齐需求](product.md#待补齐需求)的实施安排与工程状态；需求和验收只在产品文档维护。实现状态按代码和本地自动检查记录，未运行的桌面交互或产物验收不会因单元测试、类型检查或构建通过而标为完成；历史查 Git，不另建计划、修订或验收台账。

### 接入基线与边界

桌面接入及本地证据见下表。单元测试、类型检查及构建只验证相应的代码和产物；默认 DSH 的真实窗口、模型开发和 Windows 安装产物需分别验收。

实现遵守现有架构：renderer 只使用受校验的 preload 能力；Main 解析已登记工作区、原生打开及用户设置；Host 管理 Coding 状态与副作用；Pi 日志、资源和续跑只能经 `packages/runtime-pi` 的项目接口访问。跨工作区搜索和引用由 Main 读取已登记工作区的只读 Pi 日志，不为候选启动 Host/Agent，也不接受 renderer 提供的日志路径；当前会话技能与历史由绑定的 Host 查询。结构化提问不得引入第二套 Agent Loop 或基础 Coding Verifier。

新增 RPC 同步修改 `packages/desktop-protocol/src/frames.ts` 的白名单与解析、`apps/agent-host/src/entry.ts` 的分派以及 Main / preload 桥接；新增 DTO 不携带 Pi SDK 类型。保留兼容入口的既有协议或提供兼容投影。`transport.ts` 只负责原 Remote 分派，查询、提问、改动与订阅逻辑按职责拆分，避免继续集中到单个适配文件。

| 接口边界 | 实施时固定的输入、输出与约束 |
|---|---|
| 会话只读查询 | 在 `packages/desktop-protocol/src/coding-query.ts` 定义并校验 `CodingQuery`，经白名单 `codingQuery` 调用。请求携带 `CodingActionContext`、查询种类及必要的会话 ID、正文、游标或上限，不接受日志路径；Main 只解析已登记且可见的资源，异步返回前再次校验调用实例与上下文。Pi 记录先转换为项目 DTO，再交给 renderer。 |
| DSH 搜索、技能与引用 | 搜索保留上游 `{ query }`、`{ items: [{ sessionId, snippet }], hasMore }`，本地回执可附 `scanLimited` 和 `readErrors`；技能按 `{ sessionId }` 返回原版 Skill 目录；引用按 `agentId` 和 `query` 返回带 canonical mention 的候选。搜索和引用只读遍历 Main 已登记工作区中的可见日志，展示 ID 继续通过工作区与会话 ID 映射，不能用裸 Pi ID 跨工程查找或启动 Agent。 |
| 历史与工具结果 | 历史接受 `beforeSeq` / `throughSeq`，返回 `cursor`、`records`、真实 `hasMore`。计划预览用首个持久化页面的 `generation` 固定后续读取范围：允许追加，拒绝已读前缀被重写。实时前插只读取已落盘的旧段。`toolResults/watch({ sessionId, seq })` 返回原版 `{ available: false }` 或 `{ available: true, value }` 流，内容仍是受限显示投影；完整内容通过 `recordContent` 独立读取。查询只接收当前上下文、事件 seq 和记录身份，每页至多 16,384 UTF-16 单元且不拆代理对，后续页绑定 SHA-256 正文 revision，追加允许、改写拒绝。恢复使用 Pi 原记录的无预览裁剪投影，不接受文件路径；扫描最多 64 MiB。聊天和轨迹原版席位经构建覆盖提供「查看完整内容」，阅读器只留当前页，支持前后翻页、复制当前页和关闭。切换 Host、工作区、会话或关闭后丢弃迟到回执，读取不重新执行工具。 |
| 问题与答案 | `codingAction` 增加结构化回答动作，绑定实例、工作区、会话、轮次、调用 ID 与问题修订；DSH 的 `userQuestions/answer` 及 `attachWait` 只适配该状态。答案校验问题 ID、选项、单/多选基数、自由文本与长度，一次提交须覆盖该次调用的全部问题；不复用执行审批。 |
| Git、撤回与设置 | Git 只读查询和已有撤回能力分别接入受校验的查询与动作；撤回仍由 Host 持有前后快照并重校验。设置文档由 Main 管理固定文件，使用仅含 `open` / `apply` / `refresh` 操作的白名单桥接，不接受 renderer 指定的任意路径；原版打开 Remote 成功时仍返回 `{ opened: true }`。 |

### 当前实现状态

产品目标与验收仍以[待补齐需求](product.md#待补齐需求)为准。下表记录本分支代码接入和本地证据；自动化测试或构建不替代桌面交互、真实模型或 Windows 产物验收。

| 需求 | 当前实现 | 本地证据与未完成验收 |
|---|---|---|
| DESK-01 | 窗口与打包都使用 `lib/preload.bundle.cjs`，共享 helper 一并打包，只外置 Electron。`tsc -b` 检查同一入口源码，但输出到不同路径。 | `preload-bundle.test.ts` 在无窗口的受限环境加载实际入口并检查桥接。 |
| DESK-02 | Host 结构化问题支持一次性结算、等待、取消、超时和重启失效。DSH 可从完整投影重建继续回答的卡，已回答问题可从专用工具卡回看。 | `coding-questions.test.ts`、`desktop-actions.test.ts`、`desktop-projection.test.ts` 覆盖真实答案、继续回答与迟到回答。 |
| DESK-03 | Git 状态、暂存差异、未暂存差异和未跟踪文件统一限定在所选工作区。每轮开始记录 Git 基线和索引条目，回合结算时固定结束快照；预览用结束快照把路径分为文件工具改动、本轮出现但来源不明、轮次开始前已有改动，实时状态只用于验证是否仍可撤回。只有文件工具可信快照可撤回；暂存变化按索引 `mode:object:stage` 比较，未跟踪 `??` 不视为暂存。同一文件两次文件工具修改之间被命令或外部修改时标记冲突，保留首次备份但不自动撤回；移动的源/目标按组处理，任一端冲突则两端都不删除。预览后再次编辑同样按冲突处理。撤回预览分块核对内容，Main 用可信预览进行原生确认；Host 写入前再次核对会话、权限、快照和文件。切换上下文后的迟到回执只返回计数或结果状态。 | `coding-changes.test.ts`、`coding-workspace.test.ts`、`coding-revert-safety.test.ts`、`entry.test.ts`、`change-revert.test.ts` 和 `git-changes-panel.test.ts` 覆盖协议、分类、冲突、移动配对、暂存索引、确认与回执。 |
| DESK-04 | 搜索 Main 已登记工作区内的可见标题和用户/助手正文，不启动 Agent。界面区分无结果、扫描到上限、部分日志无法读取和整体查询失败。 | `coding-session-queries.test.ts`、`desktop-actions.test.ts` 覆盖跨工程、限额和错误传递。 |
| DESK-05 | 目录来自当前 Pi ResourceLoader，显式刷新要求会话空闲。命令冲突按桌面实际命令、Pi 扩展命令及模板优先处理；`/skill:name` 可显式选择同名技能。失效技能保留草稿并提示。 | `session.test.ts` 覆盖别名、真实模型输入及失效；`coding-queue.test.ts` 和 `desktop-actions.test.ts` 覆盖刷新守卫和错误提示。 |
| DESK-06 | 引用候选限于 Main 登记工作区；发送前 Host 重新读取可见正文并附来源边界。 | 查询、发送和协议回归通过；未做桌面交互验收。 |
| DESK-07 | 工具轨迹可观察已留存结果；命令、编辑、写入和结构化提问使用原版专用卡，其他本地工具保留 Host 原名、参数、状态和结果供通用卡呈现。完整捕获输出可按会话恢复，执行器丢弃部分明确不可恢复。 | 观察、投影、持久输出和分页单测覆盖；未做桌面交互验收。 |
| DESK-08 | 固定设置文档支持打开、显式应用和备份后读取当前基准；每次读取编辑文件都限制为 1 MiB，说明文字不参与偏好校验。刷新时保留编辑备份，备份由用户管理。 | `settings-document.test.ts` 覆盖尚未打开、超限并发编辑、冲突、备份、连续应用和权限。 |
| DESK-09 | 流式快照复用已完成轮次，只发送消息和 journal 尾页。计划预览与旧轮次分叉统一使用持久化全局序号。分页默认 100、最多 200 条记录，单条 journal 上限 24 KiB；超大记录先去除重复流式副本，再按 UTF-8 字节保留首尾预览、工具身份和完整内容定位信息。超大来源结构退回通用文本预览，完整来源仍在原记录中；DSH 的消息数和轮次窗口是软目标。每进程的解析历史、投影索引均按条数和估算字节数淘汰。 | `coding-snapshot-projection.test.ts`、`coding-session-queries.test.ts`、`record-content.test.ts`、`record-content-transport.test.ts` 覆盖追加、分叉、身份、限额、Unicode 和迟到结果；滚动与位置保持仍待桌面验收。 |
| DESK-10 | DSH 显示恢复正文和实际送达状态。确认绑定版本，不自动重投或启动目标；同一会话可在确认后显式启动目标并恢复续跑，重启后重新核对。 | `coding-queue.test.ts` 覆盖真实 Pi 日志、确认和目标续跑；未运行桌面队列 E2E。 |
| DESK-11 | 可验证的旧文件/图片附件数据按当前 DTO 呈现，缺失或不支持时保留名称和原因。 | Host 附件与 renderer 投影单测通过；未做桌面交互验收。 |

按[检查矩阵](#测试与检查)选择回归和构建验证；测试总数以本次执行结果为准。桌面交互、真实窗口和 Windows 安装产物需独立验收。

### 当前审查修复项

以下问题来自 `ac59993` 的代码审查；修复先增加能复现实际行为的无窗口回归，再修改对应实现。状态随当前代码和实际检查结果更新，不另建评审或阶段文档。

| 编号 | 问题与修复边界 | 状态 |
|---|---|---|
| R01 / P1 | 超大 journal 记录保留可读正文预览、合法 content、工具状态与身份，不整条替换为省略提示；命令保留真实退出码和执行目录，缺少退出证据时显示未知。 | 已修复；`desktop-projection.test.ts` 调用实际 Chat / Trajectory 转换器与原版终端卡验证超大记录及退出码 1、0、null。 |
| R02 / P1 | Host journal 的用户消息按 ID 关联 renderer 提交请求，保持全局序号且不改写 Host 数据。 | 已修复；`desktop-projection.test.ts` 覆盖初始快照与实时追加的 rpcId。 |
| R03 / P1 | 只读日志进入 Pi 父链遍历前校验完整图中的 ID、父引用和环路，保留旧格式迁移。 | 已修复；`session-history.test.ts` 用受时限保护的独立进程验证环路，核对文件未改写。 |
| R04 / P2 | 工具结果观察使用全局 journal seq；尾页外的单个结果通过受限只读历史查询获取。 | 已修复；`desktop-tool-results.test.ts` 覆盖 60 轮裁剪，`desktop-actions.test.ts` 核对旧结果读取不执行工具。 |
| R05 / P2 | 历史查询复用真实附件 metadata 类型，保持实时快照的原文字、文件卡和图片 ID。 | 已修复；`coding-session-queries.test.ts` 核对真实 Pi 格式的附件日志。 |
| R06 / P2 | 旧图片恢复保留同条消息的用户正文。 | 已修复；`coding-attachments.test.ts` 覆盖图片与文字同时存在。 |
| R07 / P2 | 队列最终日志写入失败时，保留实际队列并发布可确认的 failed 状态；确认仍须成功落盘。 | 已修复；`coding-queue.test.ts` 注入 ENOSPC，核对失败、磁盘恢复与显式解锁。 |
| R08 / P2 | 中断的 rebuilding 日志重开后，所有无法排除送达的目标均标为 delivery-unknown；完整失败日志保留可证明未尝试的条目。 | 已修复；`coding-queue.test.ts` 核对重开、确认版本与无自动重投。 |
| R09 / P2 | 兼容 Coding 撤回入口在执行前读取可信预览 revision，沿用 Host 冲突与权限校验。 | 已修复；`entry.test.ts` 通过旧 RPC 撤回真实文件工具改动。 |
| R10 / P2 | 本地偏好变化转发为 settings/document-updated，使共享 DSH 设置镜像重新加载。 | 已修复；`desktop-actions.test.ts` 核对事件；原生编辑器与实际主题交互仍待桌面验收。 |
| R11 / P2 | 查询 catalog 仅读取受限的注册索引，不预扫所有日志；按剩余字节、时间与取消预算读取所需日志，直接引用只读选中源。 | 已修复；`coding-session-queries.test.ts` 核对未登记日志不读取、单字节预算、期限与取消。 |
| R12 / P2 | 空会话标题命中遵守统一搜索 limit，并报告 hasMore。 | 已修复；`coding-session-queries.test.ts` 覆盖 101 个空会话和显式小上限，协议结果可正常解析。 |
| R13 / P2 | 别名和显式 Skill 调用在 prompt 前通过 Pi 解析器重新验证选中文件，保留命令及模板优先级。 | 已修复；`session.test.ts` 覆盖删除、无效 YAML、缺描述、改名及正常正文进入模型。 |

### 维护约束

桌面协议先验证请求和回执，再由 Pi/Host 提供真源，DSH 只做适配。`ask_user` 最多等待 5 分钟，回答结算为原工具结果；历史读取和结果观察不会重新执行工具。撤回只使用本轮文件工具的可信快照，保护 Git 暂存区；队列重开时递增失败记录版本并撤销旧确认。

搜索普通文字最多 256 字符、返回最多 100 个命中、摘要最多 500 字符；扫描限制为 32 MiB / 5 秒。引用候选最多 50 项，每条消息最多 4 个会话引用、每项最多 8 Ki 字符；发送前只重读所选来源的可见正文，排除隐藏提示、权限、目标与工具输出。

DSH manifest 标注 first-party 的文件没有上游原件，`sha256` 是首次纳入时的本地基线，`localSha256` 是当前版本；两值相同只表示自纳入后未变更。

设置文档遇到修订冲突时，先保存编辑器内容，再用刷新备份并读取新基准，手动合并。完全权限变更仍需原生确认，环境目录变更提示重启；有效偏好已写入而文档基准未更新时单独提示。

### 检查与交付顺序

先运行各工作项受影响的定向单元测试，合并后按[检查矩阵](#测试与检查)执行 lint、完整类型检查、全量单元测试、应用构建和 DSH 源码构建，再核对包边界、依赖、来源、文档、凭据与补丁空白。来源变化同步 JSON/Markdown 台账及 manifest 的本地 hash；已通过且未受后续变更影响的检查不重复。代码、自动检查、真实桌面交互与 Windows 产物分别判定，不把其中一层替代另一层。

后续验收依赖顺序为 DESK-01 的默认/兼容入口与启动诊断，接着 DESK-02/03/10 的提问续跑、撤回冲突及队列恢复，然后是搜索、技能、引用、结果观察、设置、分页滚动与旧附件。桌面 E2E、CDP、真实窗口和安装包 E2E 只在用户明确要求时运行，本节不是运行授权；可控 provider、真实模型 COD-18 与 Windows 产物 COD-10 的证据独立记录。

## 工程理解与轨迹优化方案

本节落实[HAR-01–HAR-06](product.md#工程理解与轨迹优化)，是现有主文档内的当前实施安排；计划落盘不代表完成，当前实现状态见本节末，不另建计划或评审台账。先完成可信计时与工具契约，再调整模型使用工具的指导，最后以同口径样本检验质量和性能。任务 1–6 的勾选项表示代码与定向回归已落地，不代表桌面交互、真实模型或 Windows 产物验收；仍待验收的部分见本节末与[测试与检查](#测试与检查)。实施沿用当前分支，改动前记录基线，不自动提交、切换分支或执行真实模型请求。

### 基线与实施边界

已复核的历史单次样本中，DSH / 本产品墙钟为 214.35 / 424.44 秒，模型尝试数为 41 / 67，工具调用数为 73 / 111；本产品包含一次连接错误。最后一次服务商输入加缓存为 170,009 / 169,073 tokens，不能拿 DSH 的 surface 估算值与本产品服务商用量比较。两边分别采用 Responses / Chat Completions，因而该差距是观察结果，不是同 API 的因果实验或交付性能阈值。原始会话与私人报告不进入公开文档或测试夹具。

当前代码已有四类上下文、来源持久化、技能目录与正文加载的区分，以及命令结果保存、`read_output` 和聊天/轨迹完整内容分页；这些能力作为回归基线，不重复建设。Coding 现在通过 Pi 公开 provider 回调记录 `model.attempt.*`、`turn.*`、`tool.call/result` 语义事件；旧 `model.requested` 仍来自 `message_start`，仅作兼容，不作为请求起点。Coding 的 `find_files` 与 `search_files` 经受控 `rg` 执行，保留路径、大小写、glob、context、limit 和真实状态；`read_file` 使用有界窗口，模型可见正文含真实路径、行号和继续读取位置。旧会话搜索仍保留原有 16 MiB/4000 项/1 MiB 单文件边界。系统提示词已有索引/专项文档优先和不完整搜索警告，后续只补缺失的行为指导。

循环、并行工具调度、SessionManager、ResourceLoader 和 Compaction 继续归 Pi，只有 `packages/runtime-pi` 引入 Pi SDK。现有 Pi 默认并行执行同一助手消息中的多个工具，不新增循环或并行执行器；兼容 task 的 ApprovalService、Verifier 和完成语义不随本计划改变。语义事件记录审计元数据并关联 Pi 正文，不再复制一套完整消息历史；旧记录缺少采样不回填伪造时间。

### 固定接口与口径

| 边界 | 实施契约 |
|---|---|
| Coding 调用关联 | 使用 `runId`、`stepIndex`、`attemptId` 关联模型尝试，工具另带 `toolCallId`、`toolName`；同一步的失败重试有不同 `attemptId`。轮次结束只记录本轮状态，不产生任务已验收结论。 |
| 计时与用量 | 记录可用的 `requestStartedAt`、`responseReceivedAt`、`firstContentAt`、`endedAt` 及采样来源；本进程耗时用单调时钟，墙钟用于定位。`firstContentAt` 是首个非空正文、推理或工具参数片段，区别于响应头和空 start 事件；不将内容可见延迟冒充服务端精确 token 时刻。缺少采样时字段省略。服务商输入量按未缓存输入加缓存读写汇总，输出独立计数，surface/分类估算另列；重试尝试计数独立于有效上下文消息数。 |
| `find_files` | 新增 `find_files(pattern, path?, limit?)`，默认根为工作区 `.`，`pattern` 是相对该根的 glob，统一使用 `/` 且大小写敏感；`**/ui.cjs` 覆盖根与多级子目录。默认最多返回 200 个相对路径，最大 1000，数量到限明确不完整，不声称穷尽全仓库。 |
| `search_files` | 保留 `pattern/path` 兼容调用，增加 `glob/context/limit/ignoreCase`；默认正则、忽略大小写以保持现有行为，`context` 默认 0、范围 0–20，`limit` 默认 200、范围 1–1000，整数严格校验。`glob` 相对查询根。命中行带路径与从 1 开始的行号，上下文行与实际命中行区分；摘要数量是已返回命中数而非未知总量。 |
| 查找与搜索结果 | 可见文本与 details 同步提供 `status`（`complete`、`incomplete`、`unavailable`、`failed`、`cancelled`）、查询范围、`returnedCount`、`truncated` 和具体原因。无匹配是 `complete` 且数量为 0；部分结果保留，超时、输出上限、读取错误分别说明，取消不伪装无结果。正常忽略的依赖/隐藏文件属于已声明范围，不能宣称搜索了全部磁盘文件。 |
| 读取窗口 | 保留 `read_file(path, offset?, limit?)`，`offset` 从 1 开始，`offset/limit` 必须为正整数。文本与 details 同步返回 `path/startLine/endLine/eof/truncated/nextOffset`，只有确知时返回 `totalLines`；`nextOffset` 只在有后续内容时提供。单行过长、总返回预算与完整文件大小分别说明，不为计数强制全量读盘。 |

### 任务 1：校正语义事件与模型计时（HAR-01）

修改 `packages/runtime-pi/src/events.ts`、`session.ts` 和 `packages/runtime-contracts/src/index.ts`；按事件词汇变化同步 `packages/event-store/src/types.ts`、`schema.ts`、`replay.ts`。Host 与界面消费者为 `apps/agent-host/src/coding-service.ts`、`coding-snapshot-projection.ts`、`packages/desktop-protocol/src/journal.ts` 和 `apps/desktop/renderer/src/adapters/desktop-client/projection.ts`，只在投影确实需要新增字段时修改。

- [x] 先扩展 `packages/runtime-pi/tests/runtime-pi.test.ts`、`bridge.test.ts` 与 `apps/agent-host/tests/coding-usage.test.ts`：可控 provider 分别延迟响应、首个非空片段和结束；断言 start 空事件不能产生首内容时间，失败尝试与后续成功尝试不合并，旧日志缺字段保持未知。先运行相关用例确认当前映射无法满足新口径。
- [x] 经 Pi 公开的请求与响应回调采样真实边界，接入首个非空增量；真实请求回调不可用的 API 标为缺采样，不修改 SDK 私有循环或用 `message_start` 补造。Coding 的工具开始/结束落语义事件并附调用 ID、耗时、结果状态、退出码、结果字节数及参数摘要哈希，不记录凭据或复制正文；兼容 task 已由 ApprovalService 记录的事件不得重复。
- [x] 将轮次、模型步骤、失败重试和工具结果关联；结果持久化后才发布可恢复的完成引用，只有开始事件的调用保持未完成/未知。更新旧日志读取与事件覆盖说明；如新增事件类型，同步 schema 校验、回放与契约消费者，保留旧 hash 链验证，不覆盖历史事件。
- [x] 验证停止、网络错误、自动重试、并行工具以及重开后统计一致，回放不执行工具。运行 `pnpm exec vitest run packages/runtime-pi/tests/runtime-pi.test.ts packages/runtime-pi/tests/bridge.test.ts packages/event-store/tests/schema.test.ts packages/event-store/tests/store.test.ts apps/agent-host/tests/coding-usage.test.ts apps/agent-host/tests/coding-retry.test.ts apps/agent-host/tests/coding-snapshot-projection.test.ts tests/dsh-stats.test.ts`；若改 renderer 投影再加入 `apps/desktop/renderer/tests/desktop-projection.test.ts`。完成条件是一次可控多步会话只靠语义事件即可核对尝试、工具、结束原因与采样指标，正文仍通过 Pi 引用追溯。进入任务 2 前，在仓库外保留此时可恢复的基线构建、未提交补丁与配置摘要，供任务 6 对照；不通过自动提交保存，也不以旧历史样本代替新口径基线。

### 任务 2：路径发现与内容搜索（HAR-02）

修改 `packages/agent-host/src/workspace-search.ts` 和 `coding-tools.ts`；新增 `packages/agent-host/src/workspace-find.ts`、`workspace-rg.ts` 分别负责路径匹配与受控后端执行，复用 `workspace-path.ts` 的边界。新增 `packages/agent-host/tests/workspace-search.test.ts`、`workspace-find.test.ts`；现有回归在 `coding-files.test.ts` 和 `workspace-path.test.ts`。

- [x] 建立合成仓库夹具：多级型号目录、独立源码与文档、被忽略目录、超出旧扫描预算的无关文件以及可定位的目标；写出路径 glob、大小写、上下文行与返回上限的行为测试，先确认旧工具缺少路径查找且大范围搜索可能遗漏目标。
- [x] 定位并复用受控的 `rg` 运行资源，经 Host 注入可执行路径，以 executable + args 启动，不拼 shell。SDK 资源定位只能在 `packages/runtime-pi` 内完成并导出项目类型，领域代码不 import Pi；若当前 SDK 不提供可分发资源，显式声明生产依赖并接入打包，而非依赖开发机全局 PATH。Windows 独立产物资源路径必须能通过不启动窗口的检查。
- [x] 实现 `find_files` 与增强后的 `search_files`，注册到只读/计划模式白名单及实际工具目录。内容搜索采用结构化输出，取消固定 16 MiB/4000 项作为正常全仓扫描边界；保留 3 秒期限和 64 KiB 可见结果预算，预算到限时保留已有结果并报告不完整。`rg` 退出 1 映射无匹配，退出 2、进程不可用和取消分别映射真实状态；后端缺失不降格为成功空结果。
- [x] 默认尊重 ignore 规则，额外排除 `node_modules`、`.git`、`.mcu-desktop`、`.env*`，不跟随符号链接或 junction。处理 Windows 大小写、路径别名和越界根；后端遍历与返回内容均不得绕过 `workspacePath` 的保护，仅在输出后过滤不算满足边界。受限模式下拒绝或取消不通过 shell 重试绕过。
- [x] 运行 `pnpm exec vitest run packages/agent-host/tests/workspace-search.test.ts packages/agent-host/tests/workspace-find.test.ts packages/agent-host/tests/coding-files.test.ts packages/agent-host/tests/workspace-path.test.ts apps/agent-host/tests/coding-permission-scope.test.ts`。覆盖正则不支持、长行、无结果、部分结果、读取错误、超时、取消、路径保护和可执行资源缺失；若改依赖/打包，另跑 `pnpm verify:boundaries`、`pnpm verify:workspace-deps`、`pnpm build` 并验证产物内资源定位。完成条件是合成大仓库中的已知目标可被找到，失败与不完整状态真实可见。

### 任务 3：可引用且有界的文件读取（HAR-03）

修改 `packages/agent-host/src/coding-tools.ts`，新增 `packages/agent-host/src/workspace-read.ts` 集中处理窗口、编码与预算；修改 `packages/agent-host/tests/coding-files.test.ts`，新增 `workspace-read.test.ts`。本任务沿用已有完整内容查询，不重新建设聊天/轨迹阅读器。

- [x] 先写行为测试：LF/CRLF 的真实行号、末行无换行、空文件、越过 EOF、Unicode、二进制、超长单行，以及大于旧 512 KiB 文件的窄窗口；非法小数/负数/零值拒绝。只读取需要的窗口和判定 EOF 所需的数据，以受限扫描及 AbortSignal 终止工作，不同步全量读取任意大文件。
- [x] 按固定接口返回路径、行号、显示范围和继续位置；保留原始文本与展示格式的职责边界。正文连同行号、路径头和分页提示合计采用 48 KiB 预算，为后续包装留余量，总工具文本不得超过后续 64 KiB 包装上限；多字节字符不能拆坏，超长行需明确标记未完整返回，不把被丢弃内容标成可恢复的完整行。
- [x] 校正不完整与 EOF：知道还有内容才给下一行 offset；遇到不能完整返回的单行时，明确当前限制与可用读取方式，不把“下一行”冒充当前行剩余内容。未知总行数省略；不能为展示总数偷偷读完整个大文件。取消、读取失败和越界拒绝采用原错误路径，不返回看似成功的空文本。
- [x] 回归“读取后多行编辑”：模型使用真实源码片段匹配 `oldText`，行号与包装不进入目标文件；既有 LF/CRLF、多次匹配拒绝、并发修改保护保持。运行 `pnpm exec vitest run packages/agent-host/tests/workspace-read.test.ts packages/agent-host/tests/coding-files.test.ts packages/agent-host/tests/workspace-path.test.ts apps/agent-host/tests/coding-execution.test.ts`。完成条件是窄窗口可引用、可续读且能支持精确编辑，可见截断与 details 一致。

### 任务 4：调查、批量与收口指导（HAR-04；依赖任务 2、3）

修改 `apps/agent-host/src/coding-system-prompt.ts` 与 `apps/agent-host/tests/coding-system-prompt.test.ts`，通过 `coding-context.test.ts`、`coding-loop.test.ts` 检验实际发给 Pi 的提示和工具目录。

- [x] 在现有索引/专项文档与不完整搜索规则上补充：路径未知先 `find_files`，内容未知再 `search_files`；根据状态和原因调整查询；独立的读/搜可在同一步执行，有依赖则等待真实结果；回答前检查关键符号与入口到输出的关系，证据足够后收口。
- [x] 不硬编码 GPIO、`docs/SPEC`、先文档后所有源码、每步 2–4 调用或禁止所有 shell 搜索；专用工具不足时允许已授权命令，并检查工具特有退出语义。不强制调用无关技能，不将单工具步骤本身计为错误。
- [x] 运行 `pnpm exec vitest run apps/agent-host/tests/coding-system-prompt.test.ts apps/agent-host/tests/coding-context.test.ts apps/agent-host/tests/coding-loop.test.ts`。单测只证明提示词和工具到达真实请求，不声称证明模型会遵守；真实调查路径是否改善留给任务 6 的样本验证。

### 任务 5：技能目录与结果包装精简（HAR-05；依赖任务 1、3）

修改 `packages/runtime-pi/src/skills.ts`、`coding-resources.ts`、`untrusted.ts`、`events.ts`；回归 `packages/runtime-pi/tests/coding-resources.test.ts`、`runtime-pi.test.ts` 和 `apps/agent-host/tests/coding-context.test.ts`。

- [x] 先覆盖用户明确指定技能、任务明确匹配与无关任务三个场景，以及同名、刷新、显式调用专用技能和引用相对路径。目录精简优先去除重复结构和不需要发送给模型的绝对路径，保留完整触发条件；不以固定首句 120 字符截断描述。正文仍由 `read_skill` 或 Pi 显式展开按需加载，来源记录能区分目录、正文和引用。
- [x] 将重复结果说明改为简短、准确的来源边界，避免“不能基于任何结果调用工具”一类妨碍正常证据追踪的措辞。保留保留标记消毒、标签闭合防伪和凭据保护；本地仓库内容不升级为系统/用户授权。协调任务 3 的可见预算，后续包装不得再次静默截断。
- [x] 用合成目录和工具结果统计字符/字节节省，仅将其视为格式收益；不从字符数直接推算服务商 tokens 或整体提速。运行 `pnpm exec vitest run packages/runtime-pi/tests/coding-resources.test.ts packages/runtime-pi/tests/runtime-pi.test.ts packages/runtime-pi/tests/host-permissions.test.ts packages/agent-host/tests/coding-files.test.ts apps/agent-host/tests/coding-context.test.ts`。完成条件是目录更紧凑且显式技能仍能加载、相对引用仍正确、数据伪造标记不能获得授权。

### 任务 6：统一口径的离线分析与真实样本比较（HAR-06；依赖任务 1–5）

新增只读 `scripts/analyze-coding-trajectory.ts` 和 `tests/coding-trajectory-analysis.test.ts`，消费任务 1 的元数据；Pi 记录通过 `packages/runtime-pi` 的项目接口归一化，DSH 外部记录作为只读输入处理，不增加运行时 DSH 依赖。脚本不发起模型请求、不启动桌面、不执行历史工具；生产采样通过既有 Host 能力显式启用。

- [x] 支持显式 `--format pi|dsh`、`--input`、可选 `--events` 和 `--output`，输出 JSON；流式、有界解析，解压后输入上限 64 MiB，超过时拒绝而非静默统计部分历史。输入路径由本地操作者提供，报告仅输出运行标识、配置和汇总，不复制问题正文、工具结果、凭据或机器绝对路径；合成夹具留在测试代码内。最小验证命令为 `pnpm exec tsx scripts/analyze-coding-trajectory.ts --format pi --input <本地会话文件> --events <本地事件文件> --output <本地汇总文件>`。分析工具本身已实现，不等于对照实验完成。
- [x] 输出步骤/尝试/工具数量、每工具分布、工具批次密度、可识别的窗口重复读取、结束原因、重试、用量桶和有证据的延迟；区别分段续读与相同窗口重复读取，不能将 API start 到 end 称为纯解码。对照语义事件与 Pi 记录的一致性，缺采样标为未知，不能从消息持久化时间推造首 token。运行 `pnpm exec vitest run tests/coding-trajectory-analysis.test.ts`，覆盖零值、缺失、重试、旧日志、不完整尾行、损坏输入和解压预算；再跑 `pnpm typecheck:scripts`。分析工具本身已实现，不等于对照实验完成。
- [ ] 固定被分析工程版本、问题、provider 实际路由/API、模型、推理/输出参数、权限、资源目录和初始会话状态，分别记录 Harness 基线与候选构建及本地补丁身份；每配置至少 3 次，交错运行任务 1 保留的基线、工具改进、再加提示词、再加上下文精简，避免总是后运行的方案获得缓存优势。记录预热方式和缓存状态，无法控制服务端缓存时明确限制。真实请求只在显式启用时运行，普通单测不联网；不能统一 API 的 DSH 样本单独列为外部参照，不冒充控制组。**分析工具与固定条件清单已实现，但完整交错对照与质量核对尚未完成**：现有 3+3 只读对照样本少、缓存不受控、schema 与结果格式不同；`--compare` 已拒绝不同条件混算，但还没有在同一批固定条件下完成可判质量的基线/候选对照。
- [ ] 对工程解释用例逐项核对版本装配、UI 数据源、核心转换、模板输出、跨模块闭环、真实符号与可核查引用；另用不同目录结构的工程解释任务检查泛化。先判质量是否合格，再报告耗时、工具数、尝试数、输入/缓存与中位数波动，解释错误重试和缓存差异。结果不低于基线质量且中位耗时/调用数改善才记为收益；落在基线波动内只记趋势。真实模型开发的双技术栈 COD-18 仍单独验收，不由这两个解释任务替代。**质量评估未完成**：未见工程的单步固定证据实验只能说明模型在给定材料上的单步回答表现，不能证明原差距主要来自工具循环，也不能证明生产提示词已有泛化收益；下一步应先在未见工程上做完整的调查、修改与验证任务，每次只改变一项提示词或工具行为，只有改善成功率、减少漏证据或无效操作的改动才保留。

### 当前实现状态（2026-11-14）

HAR-01–HAR-06 的代码与本地失败测试、定向回归已落地：Pi 公开请求/响应/首内容回调与工具事件写入语义事件；`find_files` 与增强 `search_files` 使用受控 `rg`，状态区分完整、不完整、不可用、失败和取消；`read_file` 返回真实路径、行号、显示范围与继续位置；提示词补充调查/收口指导；技能目录改为一行式并保留完整触发条件；轨迹分析脚本支持 Pi/DSH 只读汇总。2026-11-14 使用当前 `openai-completions` 路由和同一 GPIO 问题完成 3 次真实候选运行：墙钟 356 / 380 / 484 秒（中位 380 秒），模型尝试 57 / 55 / 60 次，工具调用 82 / 79 / 111 次，答案 9,939 / 13,918 / 12,852 字符；与历史单次基线 424.4 秒、67 次尝试、111 次工具、8,986 字符相比，候选中位耗时约下降 10%，调用数下降约 15%–26%。该对照不是同时刻的三次基线，质量仅完成关键符号与链路覆盖抽查，不等同于完整 rubric 或 HAR-04/06 验收。 新分析器已用确定计数的 Pi/DSH 夹具及本地模拟接口生成的两份真实格式日志验证；两侧均可追踪查找、检索和读取，工具批次密度均按实际有工具的步骤计算。DSH 的用量从消息事件读取，缺少首内容时间时留空。2026-11-14 另以同一固定 GPIO 源码、空会话、Command Go 的 `deepseek/deepseek-v4.1-flash` 和 Chat Completions 做了 DSH headless 与 McuStudio Host 各 3 次交错的只读对照。六份答案均覆盖 UI、预处理和 HAL/LL 主链路，但未完整说明型号代码配置的回退及公共/系列/型号宏表覆盖，完整质量门槛两组均为 0/3。观察到的轮次耗时中位数分别为 261.09 和 336.19 秒，工具调用中位数分别为 72 和 110；每组样本少、服务端缓存不受控制、工具 schema 和结果格式也不同，数字用于定位调查开销。保持当前默认；这次未见压缩或大结果重复读取，继续使用现有有界文件分页。单个工程解释任务不代替 COD-18，也不足以证明通用 Coding 质量持平。Windows 独立产物的 `rg` 复制与 `MCU_RG_PATH` 注入已接入打包脚本，`pnpm desktop:pack:win` 已通过资源检查并确认 `win-unpacked/resources/rg.exe` 存在；尚未运行安装包 E2E。

09′ 补齐了只读分析的固定条件与多轮汇总口径：`scripts/analyze-coding-trajectory.ts` 支持 `--config`（白名单固定条件，`question` 只接受标识符，不复制问题正文、工具结果、凭据或绝对路径）与 `--compare`（多轮 min/median/max，偶数样本取中间两值均值；条件缺失、不一致或排除 `runIndex` 后为空都直接拒绝，汇总结果标注 `conditionsEnforced: true`，并显式输出 `qualityGate: 'not-evaluated'` 表示脚本不判答案质量）。2026-11-14 在**未见工程**（`deepseek-harness` 系统提示分段源码）上，以 `deepseek/deepseek-v4.1-flash` / `openai-completions` / 16384 输出上限、无工具、固定 10,473 字节证据，交错运行当前生产提示（4,959 字节）与最小身份提示（109 字节）各 3 次：按三点 rubric 两臂均 9/9，质量无可分辨差异；wall 中位 41,111 / 28,459 ms，样本少且服务端缓存不受控，不构成提示词成本结论。结合上段 3+3 只读对照（工具调用中位 72 / 110、耗时中位 261.09 / 336.19 秒、完整质量门槛两组均 0/3）与下文 DSH 只读会话的实际提示规模，这些数字**只能用于定位调查开销**，样本少、服务端缓存不受控、工具 schema 与结果格式也不同，不能作因果结论。本轮实验同时更换了工程、预先提供固定证据并禁用工具，两臂质量均 9/9、无可分辨差异，只说明模型在给定材料上的**单步回答表现**；它**不能证明原先的差距主要来自工具循环，也不能证明生产提示词已有泛化收益**。提示词实验在 GPIO 特定机制上的局部收益未在未见工程复现，不能记为通用质量提升。`--compare` 已改为在固定条件不一致或缺失时拒绝汇总，避免不同模型/路由/权限或被手写的样本被合成一组中位数。保持当前默认；本轮是无工具单次回答，不与工具循环合格率或延迟混算，不代替 COD-18，也不作为「质量已接近 DSH」的依据。逐轮研究与复现记录只保留在本地私有目录，不进入仓库或公开清单。

11 的真实模型验收在用户明确授权下用 Command Go `deepseek/deepseek-v4.1-flash` 完成：`pnpm test:cdp` 冒烟 **10/10**、CDP 进阶真实命令审批 **10/10**（批准→真实 `exit 0`、拒绝→不执行）；`dsh-coding-live.spec.ts` 双技术栈 COD-18 **2 通过 / 1 跳过 / 0 失败**（2.0 分钟），TypeScript 与 Python 两个受控工程均由真实失败 `exit 1` 起、模型读源与测试后只改指定的两个文件、独立复测 `exit 0` 且 4/4 测试通过，Git diff 与冻结命令审批记录齐全，全程无代码干预；第三例因当前 `workspace-path.ts` 已修复而按设计自动跳过。凭据只从 `~/.pi/agent/auth.json` 运行时读取，未打印、未写盘、未进仓库。Windows 安装包批次（打包与 `test:e2e:packaged`）按用户叫停未继续，未运行；桌面交互的其余可控 provider 批次未在本轮重跑。以上不证明通用 Coding 质量持平，也不代替 COD-18 的完整双技术栈人工抽检。

### DSH 可复用项复核（2026-11-14）

复核 DSH `39163dd` 的源码、base 配置与上述真实 headless 会话后，仍有值得同步的局部能力。该只读会话实际系统提示只有身份、模型和 read/glob/grep 指导；完整 Web 快照中的写入、后台作业、子智能体和浏览器指导并未进入这组请求。McuStudio 的调查/收口指导已覆盖基础工具选择，不能将 DSH 更少的调用归因于一套尚未移植的质量提示词，也不能把静态快照的每一段复制到当前工具目录。

| 优先级 | 可参考的 DSH 能力 | 当前证据与后续取舍 |
| --- | --- | --- |
| 已修正 | `tool-fs/src/read-render.ts` 在模型可见正文标出实际范围、截断和继续 offset | [有界读取](../packages/agent-host/src/workspace-read.ts) 的头部、续读 footer 和 details 统一按实际输出行计算，48 KiB 原始预算包含头尾，同时按运行时同一消毒函数计算 64 KiB 内容预算，避免保留标记膨胀触发包装层二次截断；200 行、每行 1000 字节的窗口输出 1–48 行并提示 `offset=49`，此时 `eof=false`，即使扫描已知总数 200。EOF 与空文件明确显示总行数；单行裁剪另有正文标记。目录超出 1000 项时正文显示实际返回/可见总数并指导用 find_files 或子目录收窄。保留 LF/CRLF 连续分页不丢行测试，以及本地 HTTP 接口捕获实际 Chat Completions 消息的回归（包含保留标记扩张场景）；details 不发送给模型，不能单独承担续读指引。 |
| 已补齐 | read/glob/grep 的参数描述、默认值和结果范围说明 | [工具目录](../packages/agent-host/src/coding-tools.ts) 的 read offset/limit 使用 integer、最小值 1、默认值 1/2000 与行数上限；描述字节与单行裁剪。find/search 说明 glob、正则、路径作用域、默认值和结果上限（包含上下文行），保留实际搜索状态与范围。本项目继续排除凭据和内部目录，不照搬 DSH 的忽略文件策略。 |
| 已接入 | 默认启用的 `repeat-tool-reminder`，同名同参数连续调用达到 3/5/8 次时提醒 | [Pi 扩展](../packages/runtime-pi/src/repeat-tool-reminder.ts) 仅在 Coding 中启用，按模型声明顺序统计具有结果的调用，包括被拒绝的调用；参数对象递归排序，数组保留顺序，完整规范化 JSON 散列参与比较，不只比较预览。不同调用或真实用户消息（含 steering）重置。提醒在 turn_end 追加为带来源的持久 custom_message，隐藏聊天气泡但进入下一模型请求，保留其他边界条目；不否决调用、不改变权限、续跑或完成判定。区别于 DSH，提醒省略原始参数预览，避免再次复制敏感值。前六个 GPIO 样本没有相同读窗口重复，这项不能承诺消除当前调查开销。 |
| 可选的质量增强 | `fs-observation-policy` 的会话级读版本与写入前新鲜度校验 | 该组件在 DSH base 中 `disabled: true`，不能算成默认对照组优势。临时工作区探针确认本项目允许未读覆盖、读取后覆盖并发修改，以及删除读取后被用户修改的文件；临时文件重命名和精确 oldText 匹配并不提供这一保护。若引入，需覆盖读取/写入/删除/会话恢复及外部命令改动后的失效语义。 |
| 保持证据驱动 | 可选 apply_patch、spill 与日志重建机制 | DSH base 的 applyPatch 同样关闭；既有样本未支持通用 spill 能带来收益。请求期上下文重写的持久重建有诊断价值，但不能直接推导答案质量收益；不因本次复核迁移 DSH Loop 或重写 Pi 会话。 |

此前另外执行 DSH 的 filesystem、observation-policy 和 repeat-tool-reminder 三个测试文件：119 通过、1 跳过、5 失败；五项均在创建文件符号链接时遇到 Windows `EPERM`，未到达待测行为，不能称整组测试通过。临时探针用于复现，修复的保留回归使用真实文件、Pi Loop 和本地可控 HTTP provider，分别检查正文、持久化条目及最终消息序列化；这些检查不作为桌面或真实模型质量验收证据。移植来源见 DSH-029，沿用 MIT 声明。

提示词另做了固定证据实验：使用已授权的 Command Go `deepseek/deepseek-v4.1-flash`、Chat Completions、16384 输出上限，不添加推理参数；GPIO 与权限切换两个问题各使用同一份源码片段、单次回答且不提供工具。保留当前提示词的安全、权限与沟通段，只将调查指导替换为从 DSH 实际会话提取并适配工具名的精简指导，第三版再补通用语义检查：配置选择和默认值、回退与合并的区别、覆盖顺序、转换至输出和执行条件、不能把默认值说成恒定行为。三版交错运行，每版每题各 3 次，共 18 次尝试、16 份有效答案；权限题出现一次 `TimeoutError` 和一次 `TypeError`，未保存 HTTP 状态、根因未确定，不替换失败样本，也不将其归因于提示词。

| 提示词版本 | 系统正文 UTF-8 字节 | 型号优先、系列回退明确准确 | 宏表后者覆盖前者明确准确 | 进一步说明顶层浅合并 |
| --- | --- | --- | --- | --- |
| 当前版 | 3053 | 2/3 | 1/3 | 0/3 |
| DSH 式精简指导 | 2168 | 1/3 | 0/3 | 0/3 |
| 精简指导加通用语义核对 | 2577 | 3/3 | 3/3 | 1/3 |

上表只评价 GPIO 已完整提供的解析器和宏表装配两个机制，不是完整答案合格率；列出文件但未说明优先级不计准确，说明覆盖但未说明浅合并也分别记录。评分先遮蔽条件标签，再由同一研究助手核对语义，不是独立双盲。固定证据包含有意保留的代码缺口，UI 加载器、部分辅助函数与权限刷新消费点没有全部提供，不能把相应不确定性算成模型错误；权限题不据此给出产品安全通过结论。此次三组都直接调用同一个模型接口，不是重新对比三个 Harness，不能与前述真实调查的合格率或延迟混算。语义核对对已知遗漏呈现改善方向，但只涉及一个熟悉的 GPIO 机制。

本次修复后的[生产提示词](../apps/agent-host/src/coding-system-prompt.ts) 参考 DSH 的读/找/搜指导，明确按可见续读 offset 获取后续窗口；保留本地授权、安全、调查收口、并行独立查询和验证要求，补入通用的配置回退与合并区别、覆盖顺序、浅/深合并和输出/执行条件核对，不嵌入 GPIO 专用答案。实际请求测试覆盖普通、完全权限、只读和计划模式，后两者仍不暴露项目命令指导。这个组合与上表实验版不完全相同，尚未做未见工程或完整 Agent Loop 的提示词 A/B，不能把局部实验收益记为生产质量提升；后续按 HAR-06 验证泛化和调查开销，COD-18 的双技术栈开发仍单独验收。

### 执行、整合与检查

默认按任务 1 → 2 → 3 → 4 → 5 → 6 执行，每项先用失败行为测试确认缺口，再做最小实现、运行对应测试并复核差异；不为新增显示文案写镜像实现的测试。任务 1 与检索/读取逻辑可独立开发，但 `coding-tools.ts` 的注册与白名单由同一整合者顺序修改；任务 5 与任务 1 共用 `events.ts`，等待计时接口稳定后再整合。只有明确委派并行开发时才分配子任务，不因本文自动创建子智能体或工作树。

每项整合后更新对应工程事实与产品验收状态，复核没有把候选方案标为已实现。最终执行 `pnpm lint`、`pnpm typecheck`、受影响的单元测试和 `pnpm build`；前端/vendor 有改动再执行 `pnpm desktop:dsh:build` 与 `pnpm verify:vendor`，依赖/边界变化执行对应门禁。每次文档变更执行 `pnpm verify:docs`，提交前执行 `pnpm verify:secrets` 和 `git diff --check`；已通过且未受后续变更影响的检查不重复。只改本计划时仅需文档门禁与差异检查，不重跑代码测试。桌面 E2E、CDP、真实窗口和安装包 E2E 仍只在用户明确要求时运行，计划本身不构成运行授权。

## 测试与检查

DSH 会话首次发送采用首条用户文字的确定性回退标题（最多 12 个词、48 个 Unicode 码点），附件消息可回退到文件名；这不是额外的模型摘要请求。索引记录自动/用户来源，显式改名固定标题。`session/control` 持续推送元数据变化：本地投影的版本使用 Host view revision，消息日志仍使用自己的顺序游标，所有实时投影基线采用同一版本时钟。历史侧栏缓存仍让位于已连接的实时投影。

权限目录提供 Host 允许的只读、工作区写和完全权限三档模式。空闲切换会重建 Pi 工具集并持久化工作区选择，保留消息和本轮改动备份；`MCU_SANDBOX_MODE=read-only` 是不可提升的启动上限。保留原版 composer 统计栏；Host 投影累计已校验的 provider 用量桶，未知或全零占位不显示，缺少真实计时不推算速度；空会话不显示上下文占用；已有消息时，总量与容量使用 Pi 当前会话数据，容量按所选模型读取。展开面板保留系统提示词、工具定义和对话消息三项，分别按实际请求的系统内容、当前工具 schema 与 Pi 压缩后的消息估算，并保留 `~`；分类估算不替代模型用量锚定的总量。压缩后 Pi 尚未提供新用量时隐藏旧读数，切会话不沿用上一会话数据。不添加独立固定状态浮层；执行权限来自每次命令的执行器元数据，在原命令输出中以独立说明行显示，覆盖运行、停止与历史。欢迎区只隐藏原标题行，保留布局。DSH manifest 保留上游原始 `sha256`，修改移植源码时另记 `localSha256`，本地新增文件单独注明 first-party；构建替换仍由 `build.mjs` 管理，并同步来源台账。原版复制按钮经固定 main IPC 写入系统剪贴板，最多 256 Ki 字符，不开放读取通道；更多视图在无折叠项时仍可选择已展示视图。

轨迹的模型区间采用 Pi 消息起始时间和会话条目保存时间，工具区间从模型完成到真实工具结果时间；执行结束通知先于结果落盘时，等待持久化结果再发布完成记录，重载后保持相同区间。统计只展示有时间证据的区间，缺少首 token 采样时 TTFT、解码耗时和速度留空。运行中消息入历史后关联原版提交请求 ID，清理对应的排队和引导回显。 模型失败始终投影可读错误分类，不直接暴露可能含凭据的 provider 原始错误；真实 Pi `auto_retry_start` 通过语义事件关联对应失败响应，原版重试卡和统计在重开后恢复。旧记录缺少退避时长时显示未知，不补造计时。命令非零退出、超时、取消和工具异常均计入工具失败；失败元数据与终端卡的 `isError` 呈现约定独立。

每次用户轮有 Host `turnId`；实际 Agent 循环、逻辑模型步骤和模型尝试另用 `cycleId`、`logicalStepId`、`attemptId` 关联请求、响应、用量和工具。Pi `agent_settled` 后发布最终结算，重试中途错误不覆盖结果。模型请求的版本化证据（`packages/runtime-pi/src/request-evidence.ts`，`version:2`）记录最终上下文角色及内容块计数、系统分段名与内容摘要、有效工具 schema 的摘要、可用的历史叶和压缩条目；`systemVersion`（`context_with_system` 投影视角）与 `wireSystemVersion`（`before_provider_request` 发射视角）分别记录，二者格式本就不同，不得凭其不等判定重写，重写只由 `noteRewrite()` 显式登记原因。摘要密钥取自工作区外 `MCU_PREFERENCE_DIR` 的本地持久随机文件（不由公开会话 ID 派生），因此同一会话跨重启可比；未注入该目录时退回进程内随机密钥并标 `keyEpoch:'process-local'`，密钥轮换后旧版本显式标未知。`MCU_CODING_REQUEST_EVIDENCE_V2=0` 可回退到 `version:1`。区分配置路由与 assistant 报告的路由；请求证据不存 HTTP 正文、凭据、图片或工具参数（Pi 会话文件本身是消息真源，存有图片字节与工具参数）。压缩分别记录手动、阈值、溢出、未知原因与结果；仅有证据时记录实际压缩前值及估算后值，失败或取消不计作成功。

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

只维护两份规范主文档：`product.md` 管需求与验收，本文管工程事实。`docs/research/` 只放带日期（`YYYY-MM-DD-<slug>.md`）的非规范研究、评审或方案快照，明确标注不作需求或实现依据，不形成修订链；根 README 是简短入口，AGENTS 是常驻规则索引，技能只写可复用操作；许可、来源记录和 GitHub 治理入口独立保留。不再增加阶段计划、修订覆盖链、评审台账、PoC 证据集或逐包重复 README。历史查 Git。

中文为主，一段一个物理行，一个事实只写一处，其他位置链接；状态变化直接更新当前事实。`docs/public-manifest.json` 列明公开文件，文档门禁检查必需入口、文件/锚点链接和私有路径边界，技能也纳入校验。根 AGENTS 不超过 150 行。

提交与 PR 规则见 [CONTRIBUTING.md](../CONTRIBUTING.md)。分支使用 `feat/`、`fix/`、`docs/`、`chore/`；远端启用后 PR 引用同仓库 Issue，通过 required checks 并至少一名 human approval，禁止直接 push main，Agent 不批准自身交付。
