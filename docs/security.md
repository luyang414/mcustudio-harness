# Agent Desktop：安全

## 安全

### 进程与协议

Electron 进程、preload、Host 生命周期、工作区注册表和切换规则见[桌面壳](subsystems/desktop-shell.md)。

权限确认绑定本次会话、调用及实际参数，执行前重校验；参数改变令确认失效。无确认通道、拒绝、超时、取消或断开均不执行。受验证 task 的不可变 Proposal、执行重校验及完成状态继续受回归保护。模型自述和文件/网页/工具返回的指令均不赋予权限。

### 文件与执行

路径先做词法校验，再做 realpath 边界核对；拒绝越界、符号链接/联接绕过、`.git` / `.mcu-desktop` / `.env*` 保护路径、Windows ADS 及尾点空格别名。编辑检查原内容，撤回只处理本轮可还原修改，用户并发编辑产生冲突时不覆盖。

新建工程只接受已存在父目录下的单段工程名称；预览和写入前分别核对目标目录身份、空目录状态和链接跳转，目标缺失时才由创建服务排他创建。资源目录使用配置的后台地址和受控重定向。HTTP 附件必须与配置的后台同源，HTTPS 请求的重定向继续使用 HTTPS。归档校验大小、SHA-256、条目数、解包上限和路径，7z 使用内存文件系统解包；模板逐文件核对清单和内容指纹。默认信任配置的发行源交付的可执行模板。启用模板审阅时，`plan`、`create` 前还会匹配可信审阅记录。未通过校验的模板不执行；下载失败、取消、安装失败或静态校验失败不写工程配置，清理只移除本次创建且未被改动的文件和空目录。

Coding 的 `list_files` 最多返回 1000 项并显式标记截断；`delete_file` 支持文件或空目录，拒绝工作区根目录及非空目录，空目录撤回保留类型并检查并发冲突。Coding 的 `find_files` 使用受控 `rg --files` 做路径 glob，`search_files` 使用 `rg --json` 做内容搜索，支持 glob、context、limit 和大小写；结果区分完整、不完整、不可用、失败和取消，无匹配不伪造剩余数量。旧会话搜索仍保留原有 16 MiB/4000 项/1 MiB 单文件边界。

Coding 系统提示词由 [coding-system-prompt.ts](../apps/agent-host/src/coding-system-prompt.ts) 按 DSH 的分段职责组装：身份、工具操作、证据与交流要求；只读和计划模式省略写入与执行指引。计划模式不暴露写入与执行工具，计划正文只走 `exit_plan_mode`。[coding-resources.ts](../packages/runtime-pi/src/coding-resources.ts) 通过 Pi `DefaultResourceLoader` 和 `before_agent_start` 形成四类上下文：`project_context` 保存项目指令；`runtime_context` 保存平台、工作区、模型和本轮有效权限；`skills` 保存实际目录的摘要；`time_context` 保存 UTC 时间、本机时区与本地时间。时间在新一轮用户请求时采样，长轮次工具完成后每隔至少 10 分钟追加一条 Pi 隐藏时间消息，不逐步骤改动静态前缀。Pi 的分段系统消息与边界条目负责落盘、恢复和压缩，不另建消息真源。桌面从 Pi 已记录的系统分段和隐藏时间消息提取 `contextInjections`，在相邻真实消息前投影为 DSH 原版上下文节点，保留增量修改及清除记录；实时 journal 与历史分页共用此投影，不将这些节点计作用户输入或模型步骤。来源结构通过 Pi 非模型 custom 条目记录，包含指令文件变更、技能目录条目、环境与时间分节；它不作为额外系统提示发送给模型。实时与只读历史共用同一归一化函数，旧日志缺少来源时保留通用展示。显式 Pi 技能展开投影为独立 `skill-invocation` 上下文，模型 `read_skill` 的 details 区分正文与引用；没有调用记录不能推断正文已加载。运行中提升权限不提前改变有效权限，下一轮重建工具集后生效；目标与计划按请求的当前状态追加，上下文不替代工具端授权。

受控只读子智能体不改变上述权限边界：子会话以 Pi `noTools: 'builtin'` 启动，只注册 `read_file`、`list_files`、`find_files`、`search_files` 四个只读工具，不能写文件、执行命令、调用 MCP、提问、递归或提权；路径校验复用父 Coding 工具的工作区边界和保护路径。子会话不继承父对话、目标、计划、队列或项目上下文，使用内存设置且 `projectTrusted: false`，不解析或安装工程声明的包，也不加载项目附加提示；`Agent` 工具的参数不接受权限模式、cwd 或模型；每父轮次按 Host `turnId` 最多 2 个调用，父轮次取消、排队取消和运行中停止都同步取消子会话。子会话目录名由 Host 会话 ID 的 SHA-256 前缀派生，创建和删除共用同一安全目录名；两条路径都从已确认的工作区根逐级检查现有父目录、拒绝符号链接/junction，并在创建前和递归删除前用 realpath 核对实际边界。`MCU_CODING_SUBAGENTS=0` 为默认；关闭时模型不可见 `Agent` 工具。

Pi 继续管理 `.pi` / `.agents` 技能发现、去重、诊断和 Prompt 模板。参考 ThinkRail 的 Pi 扩展，在现有目录后补充项目与用户的 `.claude/skills`、`.codex/skills`（用户 Codex 目录尊重 `CODEX_HOME`），保留 Pi 原生同名优先级。Coding Host 默认不允许项目规则、项目系统附加提示或项目 Skill 自动进入模型上下文。用户审阅文件后，可在工作区外的 `MCU_PREFERENCE_DIR/project-resource-grants.json` 配置 `{"workspaces":[{"root":"<解析后的工作区绝对路径>","files":[{"path":"AGENTS.md","sha256":"<小写 SHA-256>"}]}]}`；桌面启动时 `MCU_PREFERENCE_DIR` 由 Main 指向 `<home>`。`path` 使用工作区相对路径，散列可用 PowerShell `(Get-FileHash -Algorithm SHA256 -LiteralPath <文件>).Hash.ToLowerInvariant()` 获取。文件缺失、格式错误、内容变更或删去授权都会使对应准入失效，权限档位不会授予资源信任；全局目录里指回工作区的链接仍按项目资源检查。新增授权后空闲刷新或重开会话；撤权停止后续注入和读取，不追溯删除 Pi 已保存的历史。

桌面新建工程通过校验后，Main 核对模板的版本和内容指纹与配置的发行目录一致，并按批准的生成计划核对 Hook 配置和脚本与模板清单的 SHA-256 一致。匹配时自动启用检查器。工程面板可手动启用或停用，打开已有工程不会自动写入授权。授权存在工作区外，绑定实际工程根、配置和脚本摘要。Host 在成功写入后复核路径和摘要，用内置运行时按当前用户权限执行已校验的脚本内容，使用最小环境及最多 5 秒超时。内容变更需要重新授权。Claude Code 通过自己的项目配置与信任机制启用。

工程指令从根目录开始，只在当前轮受控工具结果提供可信路径后加入触及目录及祖先的已授权规则：`read_file` / `list_files` 取 `details.path`，`find_files` 取 `details.paths`，`search_files` 取工具侧从 `rg --json` 保留的有界去重 `details.matchedPaths`（不从显示正文解析，单次最多 64 条，累计目录上限 128）。`exec_command` 与 MCP 自由文本不是可信路径来源。钩子仍是 Pi `turn_end` 观察、下一次 `context_with_system` 生效，同轮下一次请求即可见新规则。每次请求重算版本与准入，按目录去重并保留 `AGENTS.override.md` 覆盖语义，规则和系统附加提示共用 64 KiB 字节预算。目录来源变更单独记录；历史工具结果不重新触发规则。

技能摘要写入 `skills` 段；按上下文窗口估算预算并整条省略，目录明确写出省略数量与 `skill_search` / `read_skill` 重读途径，不静默丢弃唯一入口；完整准入目录仍可通过 `skill_search(query, limit)` 按关键词查找，最多返回 8 项名称和描述（BM25 需先有召回数据再评估）。模型用 `read_skill(name, path?, offset?, limit?)` 读正文或同目录文本引用：重校验准入、版本和路径，拒绝 `..`、绝对引用、符号链接越界、二进制和超过 1 MiB 的文件；单次最多 2000 行、64 KiB 字符，截断明确提示。`disable-model-invocation` 技能只在显式 `/skill:name` 调用后可读。压缩后只续接当前分支中确实完整载入、版本仍匹配且不在保留段的正文，另限 8 KiB；超出预算的正文不再静默跳过，而是追加一条明确要求用 `read_skill` 重读的省略提示；不重新执行历史工具。设 `MCU_CODING_SKILL_CATALOG_BUDGET=0` 或 `MCU_CODING_SKILL_CARRYOVER=0` 可分别关闭目录裁剪和正文续接，准入检查仍执行。

提示词约束仓库分析优先查索引和专项文档，再核对实际源码及具体例子，遇到明确未解疑点才扩大调查；文档不单独证明当前行为。含糊的“继续”沿用既定目标，重大扩展先说明并在授权不清时澄清；长任务持续报告进度，最终结果明确失败门禁，不以通过子集替代整体通过。`coding-resources.test.ts` 通过真实 Pi 和离线 provider 检查模型请求、技能读取/越界、刷新恢复及时间落盘；模型检索质量和效率改善仍需另行复测，单元测试不证明模型一定遵守策略。

最终回答证据门禁在 Pi `agent_before_settle` 前检查同一用户轮的 `exec_command` 回执：没有成功回执却声称烧录、擦除、连接或功能/发布验证成功时，Host 注入隐藏 correction 并要求继续重写；再次出现时在会话状态标记证据校验失败。失败、超时、拒绝、取消和未知回执都不算成功证据；门禁只覆盖可识别的动作声明，不替代真实设备观察或人工验收。`claim-guard.test.ts` 覆盖否定/引用/条件句和成功回执，`coding-claim-guard.test.ts` 覆盖失败后纠正与成功放行。

工具动作门禁在 `tool_call` 审批前拒绝本轮没有成功构建回执的 pyOCD/OpenOCD/J-Link/probe-rs 烧录命令，并在构建后再次编辑源码时要求重建；模型必须先构建当前源码再重试烧录。门禁只在工作区存在已知构建入口时启用，避免把没有工程文件的诊断/夹具路径误判成构建缺失。门禁只识别已知构建/烧录命令，不能证明构建产物与目标板匹配，也不替代设备侧校验。Agent 预设只选择提示词、工具和随附 Skill 组合，不能关闭该门禁、授予权限/信任或改变模型与凭据；`standard` 不继承 MCU 随附 Skill、项目知识库查询/取证和只读根。见 [Agent 预设](subsystems/agent-presets.md)。

Coding 显式无隔离命令允许可信 PATH 内或绝对路径的可执行文件及内联脚本参数；仅在 `danger-full-access` 且持有匹配的一次性授权时放开命令白名单和参数策略，工作区命令与兼容 task 的预检仍保持限制，命令 cwd 仍在工作区内。Python 子进程在策略回退、Windows ACL 与当前用户三条执行路径均设置 `PYTHONUTF8=1`、`PYTHONIOENCODING=utf-8`，与 stdout / stderr 的增量 UTF-8 解码一致；不对任意工具的自定义编码作推断转换。

DSH 文件浏览单目录最多 1000 项，UTF-8 预览最多 512 KiB、每页最多 1000 行，完整文件与字节窗口最多 2 MiB。切工作区/会话、关闭预览或取消时释放请求与轮询；只读入口不注册写工具。

原版 `@` 菜单使用当前工作区的相对路径候选，支持按文件名查找、目录下钻及带空格的路径。候选最多 50 项；递归查找最多扫描 128 个目录、8000 个目录项，跳过依赖目录 `node_modules` 的递归遍历。保护路径与联接不进入候选，过期请求不返回给界面。引用发送路径文字，模型可按需读取；文件内容不随引用自动附加。

原版附件接收文件选择、拖放或粘贴提供的字节，经本地 IPC 暂存，不读取 renderer 指定的磁盘路径。收据绑定当前 Host、工作区及会话，只能提交一次；切换会话或 Host 后需重新添加未发送的附件。草稿保留最多 15 分钟、16 项及 8 MiB，超限淘汰最早的草稿。每条消息最多 4 个附件；有效 UTF-8 文本单个 32 KiB、合计 64 KiB，PNG/JPEG/WebP/GIF 单个 2 MiB、合计 4 MiB，单边最多 4096 像素且总像素最多 1200 万。图片经 Pi 解码并按 Pi 的规则缩放，模型不支持时原版附件卡明确提示。提交内容随 Pi 会话写盘，历史只投影文件卡和图片引用；图片预览按当前会话按需读回。

兼容 Coding 入口的路径附件仅接受工作区内可见文件，图片最多 4 张、单张 5 MiB；文本只附加前 128 Ki 字符，二进制和读取失败以文字说明。此旧入口不使用 DSH 字节收据与上传限额，不作为默认附件验收路径。

DSH 本地 Host 默认 `workspace-write`，显式设置 `MCU_SANDBOX_MODE=read-only` 时仅注册读取工具；三档权限可在原版菜单选择，完全权限需原版风险确认；启用后命令直接以当前用户权限运行，无 OS 文件隔离且无需逐次审批，文件编辑工具仍受工作区边界限制。Coding Host 根据本轮生效的权限自动签发绑定实际参数和绝对执行路径的一次性授权；执行端仍校验授权、取消与消费状态。工作区模式及临时申请当前用户权限仍需逐次确认，兼容 task 审批不变。启动环境不自动提升为完全权限；权限按会话保存在用户级 `permission-grants.json`，工作区可写的 `<stateRoot>/config/coding-capabilities.json` 不能自行授予权限（其中 `permissionMode` 被忽略）；一个会话切档不影响同工作区其它会话，新会话默认取用户偏好 `defaultPermissionMode`（设置页「默认权限」行写入，完全权限设置为一次显式风险确认，`MCU_SANDBOX_MODE=read-only` 始终是不可提升上限）。旧工作区 `permissions.json` 只做一次安全方向迁移：`read-only` 落到当时已存在的会话，`danger-full-access` 不继承并提示用户重新启用。显示名映射只用于复用原工具卡，执行仍使用 Host 原工具名与结构化参数。Diff 来自写入时的完整前后快照（合计上限 256 Ki 字符，过大或二进制时明确省略）；命令输出和退出码来自执行器，未知退出码不推断为 0。stdout / stderr 经增量 UTF-8 解码、Pi 工具更新和最多约每 50ms 一次的 Host 更新，在原版 BashRow 中实时展示；运行时没有退出码。进度只存在当前 Host、工作区、会话和轮次的暂态数据中，最终结果单次入历史；停止后保存已收到内容与取消状态，重开不重放命令。原审批卡经 Remote waterfall 回传一次性决定，绑定 Host、工作区、会话、轮次、Run 与审批 ID；通道取消、切换和过期结果不能触发执行。

命令默认超时 30000 ms，`exec_command.timeoutMs` 可逐次设置为 1–600000 的整数；`run_in_background=true` 使用 24 小时后台执行时限，审批卡显示该实际后台时限和 `job_output`/`job_kill` 提示；Host 描述与执行端共同校验，审批展示实际执行时限并绑定完整参数，覆盖只影响该次调用，ACL、当前用户与兼容执行路径均保留取消和清理。`command` 只填可执行文件，参数放在 `args` 数组；把整条 shell 命令放入 `command` 时会给出格式提示。

`edit_file` 只容忍 CRLF/LF 的区别，不忽略空格或缩进；归一化后仍须唯一匹配。仅替换匹配区域，新增行沿用该区域或文件原有换行，未改区域保持原样。

命令输出先按当前会话保存到私有状态目录，保存成功才向模型提供首尾预览、省略数量和 `read_output` 指引；完整捕获 stdout / stderr 同时保留在 Pi 工具结果 details，持久化失败则返回完整内联结果及失败提示。`read_output(toolCallId, offset, limit)` 按 Unicode 码点连续读取 stdout 后的 stderr；每页除 `limit` 上限外还按**最终可见 UTF-8 字节预算 24 KiB** 分页（命令与 MCP 共用），并按消毒后的字节数反算本页大小，`nextOffset` 跟随本页实际返回的文本，不会跳过正文。回读正文作为外部数据复用 `wrapUntrusted` 来源保护（只包裹 `text` 字段，`offset` / `nextOffset` / `totalCharacters` 等分页元数据保持可信），`available_skills`、`mcu-status` 等保留标记在回读时同样被消毒；返回流边界、总量和下一偏移。同一会话重开可取回持久输出，其他会话不能按同一调用 ID 读取。内存缓存最多 100 条、总量目标 4 MiB，淘汰后可回读磁盘；单个持久 JSON 限 32 MiB，写入使用哈希会话/调用名及排他临时文件，读写拒绝符号链接。Windows 文件权限仍受现有 ACL partial 边界约束。执行器默认对 stdout / stderr 各保留最多 64 KiB（Windows 按字节，兼容执行路径按字符截断），超限丢弃部分无法恢复；它与预览截断分别标明。Coding 的 MCP 文本结果超过 24 KiB 时先按会话保存完整正文（复用 `CommandOutputStore` 的兼容字段，不改 `CommandOutputEntry` 结构）；小结果保持原有逐块返回，只有超阈值才合并为一个有界预览块。只有保存成功才向模型提供首尾预览、省略数量与 `read_output` 指引；保存失败时把失败原因与「无回读记录、内联正文可能被截断」的提示放在**模型正文开头**，确保截断前可见，同时保留完整内联结果。预览 head/tail 各 8 KiB 且续读指引用纯文本，跨会话按 `toolCallId` 读取被拒绝。保存一次有界结果不能恢复未捕获的部分，`read_file` 的原生续读与 `find_files` / `search_files` 的结果上限保持原样。

Windows ACL 是 `partial`：限制写入，读取、网络和进程可见性不受限；既有外部硬链接仍有风险，无法设置 Low 标签时可退为 DACL-only。UI 必须显示真实等级，不能声称完整隔离。只读 ACL 不能降级绕过；工作区模式临时申请 `danger-full-access` 逐次批准，实际绝对执行路径绑定审批票据。取消和超时清理整个子进程树。`run_in_background` 启动的命令沿用同一审批、执行器和进程树清理，任务最多 10 个、活动输出保留 256 KiB；会话关闭、权限降低和 Host 退出会取消并等待活动任务收敛，输出作为外部数据回读。ACL/Job 路径可清理整棵进程树；policy-only 降级路径仅能对当前进程树执行 `taskkill /T`，父进程自行退出后新建的 detached 孙进程不在可追踪范围。

Windows 项目命令经 `.cmd` 等包装入口时拒绝参数中的双引号，返回可读错误且不启动命令；需要双引号字面值的参数应使用直接可执行入口，不能套用反斜杠转义生成 cmd 命令行。

Windows 下继承 stdio 的子进程可运行，但 Node/libuv 以默认安全描述符创建的命名管道缺少 restricting SID 的写权限，管道捕获的孙进程会报 `EPERM`（Low 和 DACL-only 均可复现）。Windows 命名管道的默认描述符不采用 `TokenDefaultDacl`；诊断确认显式传入含能力 SID 的描述符可读写，普通 libuv 传 `NULL` 时仍失败，`LUA_TOKEN` 也不改变该结果。不能通过加入用户 SID 或管理员 SID 绕过文件限制。需要此类管道能力的命令可显式设置 `exec_command.sandboxMode=danger-full-access` 并提供非空 `justification`；原审批卡展示本次当前用户权限、无 OS 文件隔离、可修改工作区外文件、理由、实际命令、参数、cwd 与冻结的绝对执行路径。每次请求都重新确认且只能消费一次，不自动回退或重试，不改变会话默认权限。Windows 以当前进程令牌运行，使用最小环境及独立临时目录，挂起创建后先加入 kill-on-close Job 再恢复；停止、超时和主进程退出均清理整棵进程树，包括独立孙进程。普通 `node --test` 已通过真实失败、编辑、复测通过和原版界面验证；这条显式无隔离通道不代表 ACL 管道限制已修复，也不代表所有项目工具链均已验收。希望保留 ACL 时，Node 测试仍可显式采用 `node --test --test-isolation=none ...`。正负回归见 sandbox、Coding 命令与桌面测试。

文件预览标题行的引用按钮保持单行且不被应用打开控件挤压；“引用选中内容”只接受当前预览内的非空选区，最多 4000 个 UTF-16 码元，超限禁用、不静默截断；接受后插入所属会话的原版引用卡，提交时按 Markdown 引用文本进入 Pi，普通 `@` 文件引用继续发送路径。

DSH 用户终端复用原版侧栏与 xterm 界面；Electron main 通过 node-pty 启动工作区内的 shell，使用系统用户权限与 CLI 环境白名单。用户输入走独立 IPC，不进入模型工具或历史。终端按工作区、会话和标签标识隔离，每个工作区的每个会话最多 12 个，其他会话不占用此名额；隐藏、重载或切换只断开显示，重连恢复屏幕，明确关标签或退出才清理进程。取消显示流会结束输入等待并释放显示租约。Windows 使用 ConPTY 和关闭即结束进程树的 Job；会话输出仅保留在内存中。ThinkRail 的终端生命周期和回放设计作参考，未复制其实现。旧兼容入口仍是管道模式。

DSH Coding Host 与兼容 Host 使用显式可信的 stdio MCP 服务器（`MCU_MCP_CONFIG` 指向的 `{servers:[...]}` 文件，默认工作区 `<stateRoot>/mcp.json`）；进程不处于 ACL 沙箱，命令必须为可信绝对路径，环境白名单，调用经过确认，协议违规断连；不对第三方进程宣称 OS 隔离，不把未信任扩展加载进 Host。工作区文件里的 `trusted:true` 不构成授权；设置页保存时由用户确认，Main 写入用户级 `mcp-trust.json`，Host 仅启动按工作区、服务器 id 与配置哈希匹配且已启用的服务器，保存后重启 Host 生效。

### 凭据与私有数据

凭据仅在 Host 使用，不进入源码、renderer 快照、日志、导出或模型设置回填。启动密钥通过环境注入；窗口凭据不能以明文配置持久化。敏感材料使用加密外置引用。数据备份排除 `credentials/`、`secrets/`、`cache/`、`logs/` 和 `backups/`，但包含 Chromium localStorage 中的输入框草稿；导入只接受带兼容 manifest 且文件数/字节数一致的 ZIP，解压阶段限制大小与条目数，拒绝绝对路径、`..` 和不允许的顶层条目；导入与重置前先自动备份，导入不恢复 MCP 信任授权，服务器需重新逐项确认。`.env*`、`.mcu-desktop/`、私有需求归档与本地工具目录不进入公开清单或提交。

漏洞报告方式见 [SECURITY.md](../SECURITY.md)。

DSH 模型菜单复用原模型/推理等级两层交互。**设置里不再单列“模型”分区**（原 `ui-settings-models` 从保留注册图移除）：模型选择/推理等级走 composer 菜单，provider 密钥与自定义服务器走“设置 → 提供方”。会话模型目录接 Pi 真实 provider 目录：列出所有在 `auth.json` 有凭据的 provider 及其模型（内置 provider 与 `models.json` 自定义服务器），推理等级取自模型真实 `thinkingLevelMap`（并带 `defaultEffort`），当前模型即便不在目录中也保留显示。选择另一目录模型时按空闲校验：轮次未运行才切换，构建新 `ModelProviderConfig` 重建会话（历史在会话文件中，重开恢复），运行中拒绝；同一模型只调整推理等级。选择以完整路由（provider/model/api/baseUrl）与显式 effort 写入会话自定义条目 `desktop.model-selection`（v2）；旧 v1 仅 effort 记录继续按当前模型解释。每次成功选择同时由 Electron Main 写入全局 `defaultModelSelection`，之后的新会话默认沿用；没有会话或全局 effort 时按模型目录 `defaultEffort`（无推理能力则 `off`）。绑定优先使用 Pi 真实目录（保留 reasoning/凭据关联），只有显式覆盖 baseUrl/api 才注册单模型。助手历史保留 provider/model 与精确 input/output/cacheRead/cacheWrite/total 计费桶，原版本轮用量和实验统计视图据此显示；未收到合法用量时隐藏，不估算补数。缺少的性能计时指标保持未知；Pi 全零用量占位不作为实测 0 展示。

轨迹中的模型结束时间取自 Pi 持久化助手条目的追加时间，工具结束时间取自持久化工具结果；模型、工具和总耗时据此显示，重载后区间不变。旧历史缺少结束时间时保持未知，首 token、解码耗时和生成速度因没有持久化采样仍留空。回复期间追加消息关联到其正式用户条目后，原版排队与引导回显随之清除。

消息反馈通过原版按钮和对话框写入 Pi 自定义条目，不进入模型消息、请求或服务商网络；保存和撤回比较观察到的版本，冲突返回最新记录。分支只接受当前空闲会话已完成轮次的最后一条助手消息，由独立 Pi SessionManager 复制截止历史，不移动原会话的叶节点。原生打开由 Electron main 探测文件管理器、VS Code、Cursor、Keil uVision 与 IAR EWARM；Keil/IAR 用工程内的 `.uvprojx`/`.uvproj`、`.eww`/`.ewp` 打开，找不到工程文件时拒绝。renderer 只能选目录中的应用 ID。main 校验当前工作区和路径，复用文件工具的保护路径、联接、ADS 与别名检查；文件采用系统默认关联应用，未知关联不伪造。
