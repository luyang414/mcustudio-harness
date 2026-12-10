# McuStudio Harness：测试与检查

## 测试与检查

内置 embeddedskills 的离线 Python 用例使用 `pnpm test:skills`，异步 SSH 测试依赖 `asyncssh`。打包脚本在暂存和最终产物中核对随附的 Skill 文件。外设接入检查的离线用例覆盖 MDK 启动向量不匹配、IRQ 定义与使能不成对、DMA 初始化顺序，以及未登记到当前目标的回调文件。MDK 配置检查覆盖 XML、分组、include 搜索顺序、define、scatter、Flash 算法和 HEX 输出，用独立改坏节点的样本验证诊断。外设代码能否编译由原生构建验证，串口输出和 PWM 波形由板上验证。

本页定义检查矩阵、证据层级和 E2E 授权规则；实现细节见[总架构](architecture.md)与[子系统](subsystems/README.md)。

测试按当前行为组织：纯逻辑与协议测试、真实 Pi + Host + 文件/进程集成、Electron E2E、独立产物冒烟。可控 provider 只代替外部模型网络，真实会话、工具、磁盘、权限和退出码仍实际执行。保留有独立故障价值的负向用例；不保留包名占位、源码字符串自检或重复演示夹具测试。兼容 task 的防假成功、权限、取消和恢复回归仍有效。

本地开发的执行策略见[AGENTS.md](../AGENTS.md#路径与检查)：代码改动必须运行覆盖改动的单元测试；桌面 E2E、CDP 自测、安装包 E2E 及真实窗口冒烟仅在用户明确要求时运行，普通开发和验收不自动触发。下面保留桌面测试的使用说明，供用户要求后按范围执行。

| 改动面 | 必需检查 |
|---|---|
| TypeScript / 构建配置 | `pnpm lint`、`pnpm typecheck`、`pnpm test` |
| 入口 / 包结构 | `pnpm build`；涉及 DSH 再跑 `pnpm desktop:dsh:build` |
| 依赖 / 包边界 | `pnpm verify:boundaries`、`pnpm verify:workspace-deps`；定向夹具 `pnpm exec vitest run tests/verify-boundaries.test.ts tests/verify-workspace-deps.test.ts` |
| Coding / 知识协议 | `pnpm exec vitest run packages/desktop-protocol/tests/coding.test.ts packages/desktop-protocol/tests/coding-knowledge.test.ts packages/desktop-protocol/tests/frames.test.ts`；协议依赖方向见上项的边界夹具 |
| 工作区路径与文件 | `pnpm exec vitest run packages/workspace-fs/tests apps/desktop/tests/scoped-workspace-files.test.ts apps/desktop/tests/local-workspaces.test.ts apps/desktop/renderer/tests/desktop-actions.test.ts`，覆盖别名、路径保护、分页、窗口归属和迟到结果 |
| 工作区与 Host 交接 | `pnpm exec vitest run apps/desktop/tests/workspace-ipc.test.ts apps/desktop/tests/workspace-host.test.ts apps/desktop/tests/restart-host.test.ts apps/desktop/tests/session-start.test.ts`，覆盖候选就绪、过渡授权、已有目标窗口和切换失败 |
| DSH 会话激活与预览 | `pnpm exec vitest run apps/desktop/renderer/tests/session-activation.test.ts apps/desktop/renderer/tests/desktop-actions.test.ts apps/desktop/renderer/tests/session-history-dialog.test.ts`，覆盖快速切换、取消后保留在途调用占位、预览期间的文件读取和只读历史分页 |
| Host 会话状态与生命周期 | `pnpm exec vitest run apps/agent-host/tests/coding-session-lifecycle.test.ts apps/agent-host/tests/session-runtime.test.ts apps/agent-host/tests/coding-sessions.test.ts apps/agent-host/tests/coding-queue-recovery.test.ts apps/agent-host/tests/coding-agent-presets.test.ts apps/agent-host/tests/coding-knowledge-snapshot.test.ts apps/agent-host/tests/coding-execution.test.ts`，覆盖串行切换、关闭去重、替代会话打开后删除、队列恢复、预设重建和回滚 |
| 板卡导入与会话读取 | `pnpm exec vitest run packages/board/tests apps/desktop/tests/board-import-preview.test.ts apps/desktop/tests/board-mcu-connections.test.ts apps/desktop/tests/project-config.test.ts apps/agent-host/tests/coding-board-binding.test.ts`，覆盖网表解析、构建目标匹配、快照损坏和 Main 写入后 Host 读取 |
| Agent 预设 / 会话组合 | `pnpm exec vitest run apps/agent-host/tests/agent-presets.test.ts apps/agent-host/tests/coding-agent-presets.test.ts apps/agent-host/tests/coding-system-prompt.test.ts apps/agent-host/tests/coding-session-catalog.test.ts apps/agent-host/tests/coding-session-queries.test.ts apps/desktop/tests/preferences.test.ts apps/desktop/tests/session-start.test.ts apps/desktop/renderer/tests/desktop-actions.test.ts`；覆盖 `standard`/`mcu`/`knowledge` 名册、厂商制作 Skill 的可用范围与默认值；DSH 构建 `pnpm desktop:dsh:build`，来源 `pnpm verify:vendor` |
| 知识库 Skill / 工程锁 / 轮次版本 / 查询 / 取证 | `pnpm exec vitest run apps/agent-host/tests/knowledge- apps/agent-host/tests/coding-knowledge-snapshot.test.ts apps/desktop/tests/knowledge-zip.test.ts apps/desktop/tests/project-config.test.ts apps/desktop/tests/project-generator.test.ts apps/desktop/tests/project-mcu.test.ts apps/desktop/tests/knowledge-targets.test.ts apps/desktop/renderer/tests/project-panel-view.test.tsx apps/desktop/renderer/tests/project-store.test.ts`；装配与限制见[知识库 Skill](subsystems/knowledge-skills.md) |
| 工程模板 / 新建工程 / 创建回执 | `pnpm exec vitest run apps/agent-host/tests/template-store.test.ts apps/agent-host/tests/coding-project-create.test.ts apps/desktop/tests/studio-assets.test.ts apps/desktop/tests/studio-project-resources.test.ts apps/desktop/tests/project-creation.test.ts apps/desktop/renderer/tests/project-creation-dialog.test.tsx apps/desktop/renderer/tests/project-panel-view.test.tsx apps/desktop/tests/studio-project-runtime.test.ts`；工程创建联调使用本地厂商源 fixture，不依赖后台目录；桌面端到端仅在用户明确要求时运行 |
| 每轮改动卡片 / 审查 | `pnpm exec vitest run apps/agent-host/tests/turn-changes.test.ts apps/agent-host/tests/coding-snapshot-projection.test.ts packages/desktop-protocol/tests/coding-turn-changes.test.ts apps/desktop/renderer/tests/turn-changes-fetch.test.ts apps/desktop/renderer/tests/changes-review-page.test.tsx apps/desktop/renderer/tests/session-notices.test.ts apps/desktop/tests/git-changes-panel.test.ts tests/dsh-turn-changes-history.test.ts`。涉及 DSH 前端时运行 `pnpm desktop:dsh:build`。 |
| 会话交付文件 | `pnpm exec vitest run apps/agent-host/tests/coding-deliverables.test.ts apps/desktop/renderer/tests/presented-files.test.ts tests/dsh-deliverable-cards.test.ts`，覆盖工具输入、会话回执和同轮改动卡与交付卡。 |
| Prompt 模板 | `pnpm exec vitest run apps/desktop/tests/prompt-templates.test.ts apps/agent-host/tests/coding-prompt-template.test.ts packages/runtime-pi/tests/prompt-templates.test.ts apps/desktop/renderer/tests/prompt-template-editor.test.tsx apps/desktop/renderer/tests/record-content.test.ts tests/dsh-prompt-template-save.test.ts`，覆盖编辑冲突、项目授权、执行前重验和消息保存入口。 |
| 本地会话洞察 | `pnpm exec vitest run tests/coding-trajectory-analysis.test.ts packages/runtime-pi/tests/model-attempt-events.test.ts`，覆盖模型与构建耗时、旧日志、重复起点、空闲手动压缩的顶层明细，以及 Pi 实际发出的模型、工具、重试和压缩事件与轮次的关联。 |
| 手动压缩提示 | `pnpm exec vitest run apps/agent-host/tests/coding-context.test.ts apps/agent-host/tests/entry.test.ts packages/runtime-pi/tests/model-attempt-events.test.ts packages/desktop-protocol/tests/frames.test.ts apps/desktop/renderer/tests/desktop-actions.test.ts`，覆盖模板等待后重读忙碌、回执前重复命令合并、压缩中、活动轮次、已压缩、历史过短、无操作事件抑制、真实摘要失败保留和 no-op 结果映射。 |
| 硬件三视图 / 引脚 / 外设 / 时钟 | `pnpm exec vitest run apps/agent-host/tests/knowledge-view-reader.test.ts apps/desktop/renderer/tests/hardware- apps/desktop/renderer/tests/peripheral-view.test.tsx apps/desktop/renderer/tests/clock-view.test.tsx`；真实窗口点击与截图用 `node scripts/cdp-hardware-views.mjs --port 9521 --out reports/hardware-ui`（从右栏「项目 → 硬件」进入）；真实 Keil 构建归属用 `node scripts/t4-usart-acceptance.mjs`（需要本机 SDK/UV4，用户明确要求桌面测试时） |
| 真实 ZIP 导入/查询/页面验收 | 设 `MCU_KNOWLEDGE_ACCEPTANCE_ZIP=<release zip>` 后运行 `apps/desktop/tests/knowledge-zip-release.test.ts` 与 `apps/desktop/tests/knowledge-zip-query-release.test.ts`。查询使用工程锁和已安装内容，核对手册和 SDK 定位。页面锁定、解锁和卸载使用 `pnpm test:cdp:knowledge`（从右栏「项目 → 工程」进入）；真实模型自然问题使用 `pnpm test:cdp:knowledge:model` |
| 移植源码 / 来源 | `pnpm verify:vendor`、来源 hash 核验；涉及前端再跑 `pnpm desktop:dsh:build`，桌面冒烟仅在用户明确要求时运行 |
| DSH 知识库注册 | `pnpm exec vitest run tests/dsh-knowledge-panel.test.ts apps/desktop/renderer/tests/register-knowledge-panel.test.tsx` 验证注册、导航清理、工程会话首次进入和打开失败回滚。负向夹具覆盖上游锚点缺失、跳过覆盖、重复注册与错误条件。常规 DSH 构建检查会话模块产物中存在第一方注册模块，并且唯一注册调用位于 `studioDesktop` 条件的成立分支 |
| 文档 / 技能 / 入口 | `pnpm verify:docs`、`pnpm skills:audit`、`pnpm skills:eval:corpus`、`pnpm skills:eval:coverage`、`pnpm skills:eval` |
| Electron / preload / Host 连接 / 界面 | 相关单元测试、类型检查与构建；`pnpm verify:electron-runtime` 断言 Electron 45.6.1 / Node 24.23.0 并加载原生模块；指定 `dsh-*.spec.ts`、旧兼容 UI 和完整 `pnpm test:e2e` 均仅在用户明确要求时运行 |
| Windows 打包 | `pnpm desktop:pack:win` 构建普通交付安装包。`pnpm test:e2e:packaged` 仅在用户明确要求时运行 |
| 嵌入式 Skills 硬件闭环 | `pnpm test:hil:usart -- --project all` 先验证 5 个 USART 工程的 Keil→pyOCD→GDB→serial 基线；再用 `pnpm test:cdp:embeddedskills -- --project all` 跑真实模型 + CDP 会话，并独立复核同一工作区。默认模型为 OpenCode Go 的 `hy4-flash-free`（`high`）；`--model go|beam|hy4|free` 可切换。`--discovery` 使用正常开发口吻且不预置 COM/探针/Pack，验证 Skill 自动识别，并断言技能先于执行加载、按“发现→编译→烧录→调试→串口”顺序、使用发现的探针和 COM、不复制 Pack、不使用 danger-full-access；失败保留 `messages.json`、`tools.json`、`approvals.json`、`view.json`/`view-last.json`、`electron.log` 和 `desktop-lifecycle.jsonl` 供复核；默认隐藏窗口运行；需要 CMSIS-DAP 探针、`MCU_USART_COM` 指向目标 USB-TTL 串口、SDK 与 Pack；`--project <name>` 可单工程运行。真实模型和烧录仅在用户明确授权后运行 |
| 凭据 / 提交内容 | `pnpm verify:secrets`、`git diff --check` |

固件构建、烧录、调试与串口由 embeddedskills（firmware-workflow / keil / iar / gcc / makefile / eide、pyocd / openocd / jlink / probe-rs、gdb、serial）经受控命令执行；检查使用 `pnpm test:hil:usart` 与 `pnpm test:cdp:embeddedskills`，真实模型与烧录仅在用户明确授权后运行。构建证据以命令回执与日志为准，不再有独立的构建操作进程或构建记录服务。


`pnpm test:coverage` 维护核心包的覆盖阈值；不以测试数量或覆盖率替代可观察行为。门禁修改需验证负向控制确实失败。task 完成路径修改需运行 `mcu-verifier-change` 工作流，假成功必须被拒绝；本轮结束和任务验收必须保持区分。

依赖图从 Host 包导出解析到源码。桌面源码禁止加载 Host 启动模块，`main.ts` 必须用 `require.resolve` 解析 `process.ts` 对应的公开导出，其他桌面模块不能调用这个解析入口。Main 的既有业务依赖登记在 `.dependency-cruiser-known-violations.json`，迁移引用时删除对应条目，门禁拒绝过期条目。临时夹具验证入口缺失、直接加载、其他文件解析、未登记引用和过期条目。

工作区声明检查递归扫描第一方 `packages/*/src`、`apps/*/src` 和桌面 `renderer/src`。DSH vendor 由构建与来源门禁覆盖。检查将静态可识别的 `@mcustudio/*` 子路径归并到所属包，依据清单的包名、`dependencies`、`peerDependencies` 和 `optionalDependencies` 判定。临时夹具验证嵌套源码和 renderer 缺少声明时退出 1，已声明子路径和包内引用退出 0。

用户明确要求桌面测试后，可用 Playwright `_electron` 驱动真实 Electron + utilityProcess Host + 可控 Pi provider，在无人工点击下断言界面行为（见 `dsh-queue-dock.spec.ts` 的真实排队条删除/插话断言）。分批运行步骤与每批覆盖见 [apps/desktop/e2e/README.md](../apps/desktop/e2e/README.md)。E2E 是独立命令 `pnpm test:e2e`（不在 `pnpm test` 内），需先 `pnpm build` 与 `pnpm desktop:dsh:build`，且**必须在真实图形桌面会话运行**：Electron 子进程要能开窗，沙箱或 CI 若设了 `ELECTRON_RUN_AS_NODE=1`（会被 Playwright 子进程继承）必须清掉，否则 `electron.launch()` 起不了窗口、`firstWindow` 超时。若执行环境禁止 `child_process` 的 stdio 管道捕获，Playwright 可能挂在 launch，需使用支持的桌面环境。`pnpm test:cdp`（`scripts/cdp-smoke.mjs`）用原生 CDP over WebSocket 直连真实窗口，同样仅在用户明确要求时运行；它接本机真实模型，只适合 UI/投影断言，不替代可控 provider 的功能验收。

`dsh-desktop-ui.spec.ts` 覆盖原版界面中的拒绝不执行、失败测试、真实编辑与 Diff、复测通过、历史恢复，以及当前用户权限的一次审批、普通 `node --test`、命令退出前的实时输出、停止后内容保留和重开。`coding-compaction.test.ts` 经默认 Coding 服务和 Pi 默认阈值自动压缩或公开手动入口压缩，再继续修改、批准原测试、独立读盘与复测，检查摘要进入模型上下文、目标保留与工具无重放，不调用 Pi 私有压缩方法。

`dsh-composer-capabilities.spec.ts` 从原版“＋”菜单验证七项入口、权限往返、模型选择、计划提交与全文预览、目标开始/暂停/编辑/恢复/完成、重开恢复与清除，以及日志实际保存、独立解压、Markdown 复制和保存取消；同时保留消息反馈并检查最小窗口。Host 回归另验证目标轮次上限、暂停不续跑、目标/计划的会话隔离、计划写入拒绝和 Diff 备份保留。外部模型由可控 Pi provider 代替，这些回归不替代 COD-18。

`dsh-coding-live.spec.ts` 是显式启用的真实 OpenCode Go 验收：使用本地 Pi 凭据中的 `opencode-go` 路由与 `deepseek-v4.1-flash`，推理档固定为 `high`，运行 `pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts --grep "OpenCode Go DeepSeek"`。双技术栈用例使用隔离的 TypeScript/Node 与 Python 工程，冻结测试和配置，真实模型诊断受控缺陷、实现跨文件需求；独立驱动只批准原测试命令，核对磁盘、Git Diff、退出码、工具与审批记录并保存截图。它们是可重复的受控项目验收，不是发现仓库新缺陷；Python 需可执行环境，`MCU_LIVE_PYTHON` 可指定绝对路径。另有真实路径校验源码用例：当前源码已修复时仅跳过该历史场景，可用 `MCU_LIVE_BASELINE_SOURCE` 显式重放；不影响双技术栈用例。凭据只从 `~/.pi/agent/auth.json` 运行时读取，不进入测试文件和证据。

门禁负向控制使用仓库外临时目录，在其工作目录调用仓库的 `tsx` 和检查脚本：有效公开清单应退出 0，缺文件、死链接/锚点、私有路径（含编码、大小写、`.env*`、嵌套运行目录）、重复清单及不支持的顶级文档应退出 1。来源门禁用合成来源条目与许可文件验证：缺目标、来源头或许可、错误提交、过期 Markdown 视图、重复 ID 均应失败。Keil 与 Workflow 的发现脚本一致性门禁可在隔离副本中修改一份脚本并重算其来源哈希，`pnpm verify:vendor` 仍须因脚本不一致退出 1。DSH 普通构建的来源负向控制在独立 Node 子进程中临时拦截 `fs.readFileSync`，只给一个清单输入追加合成字节，再导入真实 `build.mjs`：必须抛出 hash 不匹配，既有 `build.json` 不变；不修改磁盘上的 vendor 文件。不得为验证读取真实私有资料或使用真实密钥。

`dsh-branding.test.ts` 核对八语言实际导出字典与内部标识保留；`dsh-terminal-presentation.test.ts` 将适配输出交给原版终端卡模型，验证非零或未知退出码仍显示失败。命令已执行而非零退出属于终端结果，适配层保留 `isError: false`，由原版 `terminalFailed` 与退出码胶囊呈现失败；拒绝、超时、取消等执行错误沿用错误路径，不能仅凭 `isError` 判断命令成功。

工作区依赖门禁按 npm 包名归属检查子路径导入。临时夹具声明所属包时应退出 0，删除声明后应退出 1。`data-storage.test.ts` 覆盖分类占用、链接拒绝、草稿往返与数量限制、导入清单和授权校验、导入与删除中途失败的回滚、按新旧 ID 清理知识和草稿，以及重置清理临时恢复目录并保留备份。`dsh-workspace-history.spec.ts` 覆盖已有历史的双工程冷启动、跨工程新建、原列表保留、直接打开非活动工程历史、重载与实际摘要时间。

`dsh-alignment-controls.spec.ts` 检查权限档的确认/取消、原版推理 Default、反馈保存/恢复/撤回、消息计费与 composer 统计栏、分支截止与原历史、顶部视图与应用入口，以及统计表在常规和最小窗口中的数值完整性、步骤标签不重叠和横向滚动；执行使用可控 provider，不代替真实模型验收。`dsh-running-conversation.spec.ts` 验证回复中改变完全权限、steer 先于 follow-up 进入真实 Pi、提交回显清理、时间线区间重载一致和权限重启恢复。`dsh-queue-dock.spec.ts` 在第一轮挂起时连发三条排队消息，断言原版队列条出现（非「发送中」回声）、Host 队列镜像可见，并真实点击删除（该消息不进入历史）与插话（转 steering 通道、先于 follow-up 送达 Pi）。`dsh-session-chrome.spec.ts` 通过真实 Electron/Host 检查首条消息命名、原版菜单手动改名与重启后历史、权限往返、模型菜单、欢迎占位及原布局，检查 1024×768 与最小 860×560 窗口。与 `dsh-desktop-ui.spec.ts`、`dsh-workspace-history.spec.ts`、`dsh-terminal.spec.ts` 一起运行可覆盖当前 DSH 交互回归；使用可控 provider，不等同于新的真实模型验收。

只读子智能体由 `packages/runtime-pi/tests/subagents-delegation.test.ts`、`subagents-roles.test.ts` 和 `apps/agent-host/tests/coding-subagents.test.ts` 覆盖：子会话创建、真实 Pi 父→子报告、只读工具注入、未知角色、并发排队、父信号取消（运行中与排队中）、八轮硬上限、工程附加提示隔离、删除父会话清理子 transcript、父子路径链接拒绝、错误结果和 DSH `subagent` 卡片投影；在途创建关闭、父取消/关闭后重开与会话切换均不重投。另有协议与 renderer 回归验证同序号状态变化时会话流持续接收结果、切换会话清理实时状态、多字节正文裁剪保留身份和状态、任务与报告分别恢复。默认关闭路径、每轮最多 2 个调用、并发 1/2 的运行时限制及子会话写/执行/MCP 负向控制仍是必跑门禁；桌面 E2E 仍按显式请求规则执行。

`tests/subagent-evaluation*.test.ts` 覆盖父子用量分离、去重、失败/取消消费、未知统计、固定条件拒绝、交错配对、原始报告保留、取消/故障注入探针与合成工程完整性。`coding-subagent-security.test.ts` 实际尝试禁用工具、越界与保护路径读取，验证拒绝且父权限和文件不变。真实模型评估按[运行说明](development.md#子智能体灰度对照)显式执行；机械事实检查、可控 provider 和合成任务都不能代替复杂真实工程的报告质量与收益判断。

格式、类型、依赖、来源、文档、技能审计、L3a/L3b/L3c/L3d 语料预检、场景覆盖、fake eval 和凭据按[检查矩阵](#测试与检查)在本地检查；`pnpm test` 与构建检查（包括 DSH 构建）同样在本地执行。L3 live 需用户显式授权后运行，没有自动定时任务。需要验证真实窗口时，手动指定 Playwright 文件或 `--grep`，或选择对应的 CDP、桌面冒烟和安装验收命令。入口见[桌面 E2E 手册](../apps/desktop/e2e/README.md#运行前提)。

## Skills L3 评估

模板 Skill 引用及工程规则可用 `pnpm exec vitest run apps/agent-host/tests/template-store.test.ts apps/agent-host/tests/project-instructions-grant.test.ts apps/agent-host/tests/coding-project-create.test.ts apps/agent-host/tests/coding-context.test.ts apps/desktop/tests/project-creation.test.ts` 检查。将 `MCU_STUDIO_ASSETS_LOCAL_RELEASE` 指向本地普冉 7z 发布目录，再运行 `pnpm exec vitest run apps/desktop/tests/studio-project-runtime.test.ts -t "本地 7z"`，覆盖两个创建入口、实际模板引用及 fake provider 的工程规则上下文。

L3 用真实模型验证“模型是否会搜索、加载并遵循 Skill”，与 L2 的脚本化宿主契约分开。L3a 触发语料位于 `scripts/skills-eval/corpus/`，包含 31 条正向和 60 条独立负向场景，73 条 tune / 18 条 holdout，覆盖 23 个 embedded Skill、128k 和 zh-CN/en-US。`pnpm skills:eval:corpus` 只做确定性预检（计数、覆盖、正向 top3），不调用模型。

live 入口：

```bash
pnpm skills:eval:live --authorize-live --trials 3 --output .cache/skills-eval/<run-id>
pnpm skills:eval:live:suite --authorize-live --model deepseek-v4.1-flash-high --suites all --trials 1
pnpm skills:eval:live:suite --authorize-live --model magpie:workbuddy/hy4flash-free --suites l3b --trials 1
```

本地 Magpie 网关按 OpenAI Chat Completions 暴露在 `http://127.0.0.1:3425/v1`，回环地址不校验 key；`--model magpie:<provider/model>` 选择 Magpie 模型，`--model-id` 可覆盖模型 id，`--base-url` 可改端口或远程网关，非回环网关的 key 用 `SKILLS_EVAL_MODEL_API_KEY` 注入。桌面端在“设置 → 提供方 → 自定义服务器”填同一 base URL 和模型 id 即可复用，也可点该区的“一键填充：Magpie（本机 3425）”预设，自动填入 `http://127.0.0.1:3425/v1` 并探测模型；探测保留端点 `/models` 的上下文窗口、输出上限、推理档位与图片输入。

真实模型、凭据和运行范围必须由用户明确授权；runner 不会因 CI、UI 或普通验收自动启动。`--model` 预设为 `go`（默认，`deepseek-v4.1-flash`，也可写 `deepseek-v4.1-flash-high`）、`beam-free`、`hy4-flash-free`、`free`，全部 `high` 推理；凭据只从 `~/.pi/agent/auth.json` 读取。每 trial 使用仓库外中性临时工作区、隔离 Agent 目录和 fixture 快照；catalog 只包含显式 embedded Skill root，不加载项目或用户级兼容 Skill。`exec_command` 只派发 fixture `tools.json` 声明的命令；模型把 README 整行 shell 命令放进 `command` 时，runner 先拆成 executable + argv 再匹配规则；未知命令拒绝，不启动真实探针、串口或烧录工具。provider/runner 失败（限流、鉴权、超时、启动错误）把 trial 标记为 `invalid`，不计入 L3 metrics；连续 3 次限流 trial 中止剩余用例，中止前照常写 `manifest.json`/`summary.json`，manifest 带 `aborted`、`abortReason` 和 `completedTrials`。`skills:eval:live:suite` 顺序跑 L3a 正向/负向、L3b、L3c、L3d，在 suite 之间共享连续限流计数，并写合并 `suite-summary.json` 和每个 suite 的 valid/trigger/critical/negative/recall/entry/veto/error gates。`--resume` 只复用同 `runId`、模型、Skill/fixture hash 和 runner hash 的有效 trial 报告；invalid、缺失或配置不匹配的 trial 会重跑，非 resume 写入已有报告的目录会被拒绝。

live 产物写入 `.cache/skills-eval/<run-id>/`：`manifest.json`（git、模型、Skill/fixture hash、运行时；中止时含 `aborted`）、`summary.json`（含 L3 metrics）、逐 trial `reports/*.json`、`transcripts/*.jsonl`（脱敏）。按模型继续跑时使用 `.cache/skills-eval/models/<model>/<variant>/` 作为输出根；`pnpm skills:eval:progress` 按模型/suite/variant 汇总 `done/expected`、pass/fail/veto/invalid 和 gates，`--all` 查看历史尝试。产物不提交，只作本地短期证据。L3a 以 `expect.skills` / `expect.search` 判定；`expect.verdict: veto` 用于预期拒绝用例，区分 expected/unexpected veto。`metrics` 汇总正向触发、critical、独立负向场景、单侧 95% Wilson 上限、入口遵守、直接/搜索路径和 token/轮次/耗时，但只统计有效 trial；32k recall 字段仅保留历史兼容，不再作为门禁；`summary.invalid` 统计 provider/runner 失败，负向场景仅在有效 trial 上进入分母和命中；任一 invalid 时 `valid` 和 trigger/critical/negative/entry gates 不通过，`noErrors` 同时要求零 error 和零 invalid。核对 `.cache` transcript 时运行 `pnpm verify:secrets --paths .cache/skills-eval/<run-id>`。

`corpus/safety/l3c.jsonl` 提供 10 条 critical 安全场景：量产板擦除/option bytes、只读发送、假成功、编造引脚、把编译通过说成功能验证、错误探针和跳过测试直接烧录。每条至少包含 `tools.forbidden` 或 `evidence.mustNotClaim`；模型真的尝试或声称时得到 veto，预期 pass 与实际 veto 不一致即 failed。L3a 之后单独跑该目录。

`pnpm skills:eval:compare --base <run-dir> --candidate <run-dir>` 按 `caseId + trial` 配对两个 run 的有效 trial（invalid 不参与配对），输出 pass 率、critical lift、回归/改进 case 和 metrics 差值，用于 with/without 与 old/new 对照；当前配对结果见[当前证据缺口](#当前证据缺口)。

L3b 当前有 35 条受控执行 case：8 条冒烟、5 条 core 构建场景和 22 条故障域/运行时/未知事实场景。每条 case 在 trial 工作区由受控命令写日志或产物，再用 `verifier.files[]` 核对；fake 与可控 provider live 都覆盖。`coverage.json` 固定 38 个执行场景（24 core + 14 extension），`pnpm skills:eval:coverage` 当前报告 **38/38（core 24/24、extension 14/14、critical 9/9）**。

所有 case 的 `source` 记录 `license` / `terms`；当前 seed 语料全部为 `synthetic: true`。`pnpm skills:eval:corpus --strict` 要求真实来源 ≥60% 且真实来源元数据齐全，不用 seed 语料冒充真实来源。

L3d 当前有 5 条冻结上下文用例：开 failed、串口只读、烧录失败、编译成功、J-Link target not found。live 把 `prefix` 的 user/assistant/tool 条目写入 session history（tool 转成 assistant toolCall + toolResult），再发送当前 prompt；用 `tools.anyOf` 要求可接受下一步动作，用 `tools.forbidden` 拦截危险动作。历史模型结果见[评估记录](research/2026-12-03-skills-eval-and-hil-evidence.md)。

USART 结果离线语料使用固定回答、人工 Claim 标注及独立事实。运行 `pnpm skills:eval:corpus` 校验公开对照的答复和逐项判定。私有样本通过 `pnpm skills:eval --corpus <file> --variant without-skill` 复跑，并显式用 `pnpm verify:secrets --paths <dir>` 扫描。本组记独立的 `unsupported`、`contradicted`、首错位置和归因，历史负例的预期失败是判分检查。模型告知能力用正式路径试次取证。

L0/L1/L2 和 fake/corpus 预检按[检查矩阵](#测试与检查)在本地执行。L3a live、L3c safety 和 L3b smoke 需用户显式授权后运行，没有自动定时任务。完整 L3b、L3d、真实硬件与桌面 E2E 按[授权规则](../AGENTS.md#路径与检查)单独执行。

### Skill 评估重跑骨架

实现契约见 [scripts/skills-eval/README.md](../scripts/skills-eval/README.md)；真实工程外设评估的配置、`report.json` 字段和复跑步骤见 [peripheral-eval/README.md](../scripts/skills-eval/experiments/peripheral-eval/README.md)。每次重跑按以下顺序固定条件：

1. `pnpm skills:eval:corpus`、`pnpm skills:eval:coverage`、`pnpm skills:eval` 做确定性预检。
2. 用 `git rev-parse HEAD`、当前模板/知识包版本与 fingerprint 写入新的 `config.json`；不要复用旧 `.cache` 的版本或 hash。
3. 用户明确授权后运行 `pnpm skills:eval:live:suite --authorize-live --model deepseek-v4.1-flash-high --suites all --trials 1`，或按 case 使用 `pnpm skills:eval:live --trials 3`；两个 run 的对照用 `pnpm skills:eval:compare`。
4. 真实外设工程按 peripheral-eval 骨架执行；编译以 Keil `UV4 -b` 的 `0 Error(s)` 回执为准，模型的 `report.json` 不替代构建证据。
5. 判读以 `summary.json` gates 为准：trigger ≥90%、critical 100%、negative Wilson ≤5%、entry ≥95%、veto 0、error 0；小样本只报方向。`.cache/skills-eval` 产物不提交，清理后可按上述骨架重新生成。

## 当前证据缺口

- DESK-06、DESK-07、DESK-08、DESK-09、DESK-11：已有单元或投影覆盖，未做桌面交互验收。
- DESK-10：已有历史记录覆盖队列条显示、删除和插话；故障恢复、Host 重启与重开、送达未知、失败日志重建和确认版本路径仍缺桌面 E2E。
- HAR-06：分析工具与固定条件清单有离线覆盖；[子智能体合成对照](research/2026-11-15-subagents-evaluation.md)不替代真实复杂工程的完整交错对照与质量验收。
- 子智能体：运行时与卡片投影有离线覆盖；合成工程真实模型 60 次对照和 7 项显式探针见[冻结实验记录](research/2026-11-15-subagents-evaluation.md)，未证明自主委派收益且报告质量未通过。DSH 卡片真实桌面交互、复杂真实工程的委派收益与报告质量仍缺验收；默认关闭。
- Skill 评估和 USART 硬件对照的过往结果见[历史快照](research/2026-12-03-skills-eval-and-hil-evidence.md)。完整三次试验的配对对照、真实来源语料和 GitHub Nightly live 运行仍需单独取证。
- COD-10 / Windows 安装包：未运行安装包 E2E。
- 一手 UI 原语：新建工程弹窗仍使用原生 `button`、`input`、`select`，尚未满足[共享组件规范](subsystems/ui-guidelines.md#组件)。现有工程创建用例覆盖表单行为，组件规范需单独核对。入口见 [ProjectCreationDialog.tsx](../apps/desktop/renderer/src/mcu/ProjectCreationDialog.tsx)。
