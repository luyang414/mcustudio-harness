# Agent Desktop：测试与检查

## 测试与检查

内置 embeddedskills 的离线 Python 用例使用 `pnpm test:skills`。CI 在 Windows 和 Ubuntu 运行同一测试入口，异步 SSH 测试依赖 `asyncssh`。打包脚本在暂存和最终产物中核对随附的 Skill 文件。

本页定义检查矩阵、证据层级和 E2E 授权规则；实现细节见[总架构](architecture.md)与[子系统](subsystems/README.md)。

测试按当前行为组织：纯逻辑与协议测试、真实 Pi + Host + 文件/进程集成、Electron E2E、独立产物冒烟。可控 provider 只代替外部模型网络，真实会话、工具、磁盘、权限和退出码仍实际执行。保留有独立故障价值的负向用例；不保留包名占位、源码字符串自检或重复演示夹具测试。兼容 task 的防假成功、权限、取消和恢复回归仍有效。

本地开发的执行策略见[AGENTS.md](../AGENTS.md#路径与检查)：代码改动必须运行覆盖改动的单元测试；桌面 E2E、CDP 自测、安装包 E2E 及真实窗口冒烟仅在用户明确要求时运行，普通开发和验收不自动触发。下面保留桌面测试的使用说明，供用户要求后按范围执行。

| 改动面 | 必需检查 |
|---|---|
| TypeScript / 构建配置 | `pnpm lint`、`pnpm typecheck`、`pnpm test` |
| 入口 / 包结构 | `pnpm build`；涉及 DSH 再跑 `pnpm desktop:dsh:build` |
| 依赖 / 包边界 | `pnpm verify:boundaries`、`pnpm verify:workspace-deps` |
| 知识资产安装 / 索引 / 固定引用 / 受管原件 | `pnpm exec vitest run packages/knowledge-assets/tests`；夹具与接口见[知识资产](subsystems/knowledge-assets.md#夹具与集成入口) |
| 知识主会话 / 上下文绑定 / 历史重放 / 三层 Skill | `pnpm exec vitest run apps/agent-host/tests/knowledge-*.test.ts apps/agent-host/tests/coding-knowledge.test.ts`；需要设计仓任务 1 入口与 `python`+`jsonschema`，缺失时用例显式跳过；装配与限制见[知识会话](subsystems/knowledge-session.md#受控启用) |
| 知识运行时随包资源 | `pnpm knowledge:resources:verify`（先 `pnpm knowledge:resources:stage`）；`MCU_KNOWLEDGE_PACK=1 pnpm desktop:pack:win` 会核验安装产物 `resources/knowledge`。用随包运行时复跑协议测试时把 `MCU_KB_KNOWLEDGE_ENTRY` / `MCU_KNOWLEDGE_PYTHON` 指向暂存资源。见[随包资源核验](#知识运行时随包资源) |
| 移植源码 / 来源 | `pnpm verify:vendor`、来源 hash 核验；涉及前端再跑 `pnpm desktop:dsh:build`，桌面冒烟仅在用户明确要求时运行 |
| 文档 / 技能 / 入口 | `pnpm verify:docs` |
| Electron / preload / Host 连接 / 界面 | 相关单元测试、类型检查与构建；指定 `dsh-*.spec.ts`、旧兼容 UI 和完整 `pnpm test:e2e` 均仅在用户明确要求时运行 |
| Windows 打包 | `pnpm desktop:pack:win`（普通交付，不含知识资源）；`MCU_KNOWLEDGE_PACK=1 pnpm desktop:pack:win` 构建受控知识包。`pnpm test:e2e:packaged` 仅在用户明确要求时运行 |
| Windows 安装目录 ACL（夹具） | 手动指定时运行 `node scripts/verify-g14-acl-fixture.mjs`（需 `dist/desktop/win-unpacked`；把发布文件集放进 Users 仅 RX 的目录，用 `runas /trustlevel:0x20000` 启动真实应用，验证受限令牌不能写安装目录、数据库落在可写 `userData`）。这是 ACL 夹具轮，不是 NSIS Program Files 安装轮 |
| Windows 安装 / perUser 实装 | 手动指定时运行 `node scripts/verify-g14-nsis-peruser.mjs`（需先 `pnpm desktop:pack:win` 产出 NSIS 安装包）。用 `runas /trustlevel:0x20000`（Basic User 令牌）静默安装、启动已安装应用的操作 Host、校验 `userData/mcu/operations.sqlite` 与安装目录文件集不变，再静默卸载；证据写入 `dist/evidence/g14/nsis-peruser/`。这不覆盖 `perMachine` 受保护安装目录或独立标准用户账户 |
| 操作 Host / SQLite / Job 交接 | `node scripts/verify-operation-host-s1.mjs [--packaged]`、`node scripts/verify-operation-host-s2.mjs [--packaged]`（Windows，需 GNU Make）；无窗口探针，不替代桌面 E2E |
| 构建配置 / 派发闸口 / 恢复 | `pnpm test -- apps/operation-host/tests`；摘要黄金值与 DD-06 不变量见 `apps/operation-host/tests/contract.test.ts`，确认、计划/输入变化与归档判定见 `build-scheduler.test.ts`，恢复与重新核对见 `store.test.ts`、`pending-operations.test.ts`；受限令牌集成点见 `win32-enforcement.test.ts`（仅 Windows） |
| 会话构建与工程资料 | `pnpm test -- apps/desktop/renderer/tests/build-dock.test.tsx apps/desktop/renderer/tests/project-workspace-view.test.ts apps/desktop/renderer/tests/project-knowledge.test.ts apps/desktop/tests/build-record-view.test.ts apps/desktop/tests/preload-bundle.test.ts`，覆盖会话归属、构建详情、工程资料、知识绑定和 DSH 预加载接口 |
| 构建页面真实链路 | `pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts apps/desktop/e2e/mcu-build.spec.ts`（需图形会话、D-04 SDK、GNU Make、ARM GCC 与真实模型；环境变量见 [E2E 手册](../apps/desktop/e2e/README.md#mcu-构建切片真实模型--真实-gcc)）。成功路径以 `ended + succeeded` 且产物可用作为通过条件；同工程两会话的排队、重提替代、跨会话查回、会话内构建入口/结果卡/详情（1440/1024 与 A/B 会话）与顺序切换工程副本也在该 spec 内。整应用主进程被强制结束的恢复路径见 `apps/desktop/e2e/mcu-build-crash.spec.ts`。仅在用户明确授权后运行 |
| 嵌入式 Skills 硬件闭环 | `pnpm test:hil:usart -- --project all` 先验证 5 个 USART 工程的 Keil→pyOCD→GDB→serial 基线；再用 `pnpm test:cdp:embeddedskills -- --project all` 跑真实模型 + CDP 会话，并独立复核同一工作区。默认模型为 OpenCode Go 的 `hy4-flash-free`（`high`）；`--model go|beam|hy4|free` 可切换。`--discovery` 使用正常开发口吻且不预置 COM/探针/Pack，验证 Skill 自动识别，并断言技能先于执行加载、按“发现→编译→烧录→调试→串口”顺序、使用发现的探针和 COM、不复制 Pack、不使用 danger-full-access；失败保留 `messages.json`、`tools.json`、`approvals.json`、`view.json`/`view-last.json`、`electron.log` 和 `desktop-lifecycle.jsonl` 供复核；默认隐藏窗口运行；需要 CMSIS-DAP 探针、`MCU_USART_COM` 指向目标 USB-TTL 串口、SDK 与 Pack；`--project <name>` 可单工程运行。真实模型和烧录仅在用户明确授权后运行 |
| DSH 工程、知识库与构建页签 | `mcu-build.spec.ts` 检查同一窗口和会话内的页签切换、知识库返回焦点、构建详情和退出核对。`mcu-knowledge-import.spec.ts` 检查单窗口导入、重启读回与原文检索。真实窗口按本页授权规则运行。 |
| 构建输入监测 / 结束边界 | `node scripts/verify-input-seal.mjs --case all`（Windows，需 GNU Make 与 ARM GCC，`MCU_S3_*` 可覆盖路径）；无窗口探针，证据写入 `--evidence` 目录 |
| 构建输入监测 / 产品层 | `node scripts/verify-input-seal-product.mjs --case all`（先 `pnpm build`；Windows，GNU Make、ARM GCC、`MCU_S3_*` 可覆盖路径）。直接驱动产品的 `OperationBuildScheduler` + 真实监测适配层 + Win32 构建工厂，十二例覆盖 clean、改回、退出后复核窗口改写、短暂文件/目录、通知溢出、根外依赖、联接换目标、链接脚本根外/深层 `INCLUDE`/工程内残留脚本但实际链接根外脚本，以及静默构建（`make -s`）缺少实际链接命令；证据写入 `--evidence` 目录 |
| 桌面壳生命周期 | `node scripts/verify-shell-lifecycle.mjs --evidence <目录>`（无窗口受控运行项，需先 `pnpm exec tsc -b`），事件顺序写 JSONL。释放核对与原 Job 证据另由 `apps/desktop/tests/operation-release.test.ts` 覆盖。真实桌面路径按 E2E 规则验证 |
| 操作 Host / 真实 GCC | 编译后运行 `node scripts/verify-operation-build-job.mjs [--packaged]`。设置 `MCU_PROBE_SDK`、`MCU_PROBE_MAKE`、`MCU_PROBE_GCC` 指向 D-04 的 PY32F072 SDK 和绝对工具路径。无窗口探针使用临时副本，检查构建退出码、日志、Host 退出后的 Job 停止及释放证据。 |
| 凭据 / 提交内容 | `pnpm verify:secrets`、`git diff --check` |

操作 Host 的无窗口探针（`verify-operation-host-s1/s2`、`verify-operation-build-job`）已改用 schema 5 与新接口（配置快照登记、`awaiting_confirmation` 后由用户确认、`lifecycle`/`occupancy` 字段）。`verify-input-seal.mjs` 覆盖监测实验层；产品层由 `verify-input-seal-product.mjs` 直接驱动调度器复验（十二例，含根身份复核、实际链接输入与链接脚本 `INCLUDE` 链；`make -s` 无链接命令回显时按 `linker-command-missing` 保守降级）。构建的文件系统写入限制由 ACL 沙箱提供；受限令牌不可用时派发被阻止。MCU 首条构建是已批准的**开发切片**，尚未进入产品需求基线：`docs/product.md` 的交付范围不变，切片行为按设计仓库的 D-04 验收项记录，通过前不计入当前可用能力。

已记录的运行证据：真实 D-04 构建在页面链路（`mcu-build.spec.ts`）与 build-job 探针里都得到 `ended + succeeded`，HEX 5657 B、SHA-256 与基线一致，依赖覆盖无越界、输入快照无缺口。Windows 会对被监测根**自身**的元数据变化给出无文件名通知；这类事件不被忽略也不直接判失败：封存时要求受影响根的真实路径与 arm 时一致，结束快照与起始快照的内容摘要一致，每个文件的写入/元数据时间戳未变化，且每个目录的时间戳也未变化。只比较摘要无法发现「改写后又改回」，文件时间戳发现不了「目录里创建又删除的临时文件」。监测屏障写在每个根自己的排除子目录里，结束快照在封存**之后**取，因此从起始快照到屏障完成之间出现的临时文件也会被目录元数据发现。证据不足统一按 G-18 返回 `unverified + artifact_missing`，不标成宿主内部错误。整应用主进程被强制结束后，操作 Host 通过父进程看护自行停机，Job 的 kill-on-close 让执行子进程收敛（`mcu-build-crash.spec.ts`）；重启后旧记录保持 `result_unknown` 与 `release_pending`，不自动重放。`acl` / `acl-partial` 的隔离等级在确认计划与结果详情中显示，`partial` 同时给出警告。进程树未收敛（Job 仍有活跃进程）时保持「结果未知」与占用待核对，即使根进程已退出。权限档在展示计划与实际确认之间变化时，即使最终确认强度相同也会失效并重新生成待确认计划；配置修订在确认等待期间被取代时按 `project_config_error` 阻塞，不派发旧计划。确认入口会重读磁盘上的工程配置并登记新修订，派发前还会再次向主进程核对当前会话与权限档；等待期间切到只读会让本次确认失效。同一操作只允许一个确认在途，并发的第二个确认返回 `REQUEST_CONFLICT` 且不改动操作状态；派发事务会同时核对当前待确认计划与当前有效配置修订，途中的旧确认不能落成执行尝试。取消等待/待确认操作会撤销待确认计划并释放待确认阶段的 ACL 令牌与临时目录。确认回执为 `ended + blocked` 时页面显示「未派发」及失败原因，不提示已派发。同一工程的 A/B 会话在页面链路复验：A 运行中输入变化后即使退出 0 也只有 `unverified`（`failureCode=artifact_missing`，不提供可用 HEX）；B 在 A 占用工程时排队，A 结束后进入待确认，重提生成新操作并把旧项标为 `cancelled`、页面显示替代提示。顺序切换到另一目录的工程副本时，有未完成待确认构建会拒绝切换；取消待确认后可切换，副本会话看不到原工程记录、跨工程读取被拒，副本重新登记配置后可独立构建成功，切回后原工程的成功历史与已取消记录仍可读。构建运行中强制结束操作 Host 进程后，页面显示 Host 不可用且不给出成功/可用 HEX；结束主进程并以同一 profile 重启后，旧操作恢复为 `result_unknown` 与 `release_pending`（`host_restart`），部分 `build.log` 保留、没有伪造的 `result.json`，且不自动重放。构建在运行窗口内制造超过监测上限的变更时，事件溢出按 `unverified + artifact_missing` 处理；同一工程先成功后失败，失败记录不继承上一轮 HEX（失败归档输出目录没有 HEX，上一轮记录仍显示可用产物）。关闭应用后以同一 profile 与同一工程路径重启，仍按原 operationId 与同一 `projectId` 读回成功历史且记录数不变。归档写入失败在调度器层注入验证：成功构建也只能降级为 `unverified + internal`，页面层没有对应注入入口。构建日志缺少实际链接命令（如 `make -s`）时按 `linker-command-missing` 返回 `unverified + artifact_missing`，不能退回快照里的候选链接脚本。会话内「构建」入口提交后在当前会话打开详情面板完成确认；结果卡按发起会话过滤同一操作记录，「查看详情」以同一 `operationId` 复用右侧/主区面板，关闭恢复焦点与滚动。

`pnpm test:coverage` 维护核心包的覆盖阈值；不以测试数量或覆盖率替代可观察行为。门禁修改需验证负向控制确实失败。task 完成路径修改需运行 `mcu-verifier-change` 工作流，假成功必须被拒绝；本轮结束和任务验收必须保持区分。

用户明确要求桌面测试后，可用 Playwright `_electron` 驱动真实 Electron + utilityProcess Host + 可控 Pi provider，在无人工点击下断言界面行为（见 `dsh-queue-dock.spec.ts` 的真实排队条删除/插话断言）。分批运行步骤与每批覆盖见 [apps/desktop/e2e/README.md](../apps/desktop/e2e/README.md)。E2E 是独立命令 `pnpm test:e2e`（不在 `pnpm test` 内），需先 `pnpm build` 与 `pnpm desktop:dsh:build`，且**必须在真实图形桌面会话运行**：Electron 子进程要能开窗，沙箱或 CI 若设了 `ELECTRON_RUN_AS_NODE=1`（会被 Playwright 子进程继承）必须清掉，否则 `electron.launch()` 起不了窗口、`firstWindow` 超时。若执行环境禁止 `child_process` 的 stdio 管道捕获，Playwright 可能挂在 launch，需使用支持的桌面环境。`pnpm test:cdp`（`scripts/cdp-smoke.mjs`）用原生 CDP over WebSocket 直连真实窗口，同样仅在用户明确要求时运行；它接本机真实模型，只适合 UI/投影断言，不替代可控 provider 的功能验收。

`dsh-desktop-ui.spec.ts` 覆盖原版界面中的拒绝不执行、失败测试、真实编辑与 Diff、复测通过、历史恢复，以及当前用户权限的一次审批、普通 `node --test`、命令退出前的实时输出、停止后内容保留和重开。`coding-compaction.test.ts` 经默认 Coding 服务和 Pi 默认阈值自动压缩或公开手动入口压缩，再继续修改、批准原测试、独立读盘与复测，检查摘要进入模型上下文、目标保留与工具无重放，不调用 Pi 私有压缩方法。

`dsh-composer-capabilities.spec.ts` 从原版“＋”菜单验证七项入口、权限往返、模型选择、计划提交与全文预览、目标开始/暂停/编辑/恢复/完成、重开恢复与清除，以及日志实际保存、独立解压、Markdown 复制和保存取消；同时保留消息反馈并检查最小窗口。Host 回归另验证目标轮次上限、暂停不续跑、目标/计划的会话隔离、计划写入拒绝和 Diff 备份保留。外部模型由可控 Pi provider 代替，这些回归不替代 COD-18。

`dsh-coding-live.spec.ts` 是显式启用的真实 OpenCode Go 验收：使用本地 Pi 凭据中的 `opencode-go` 路由与 `deepseek-v4.1-flash`，推理档固定为 `high`，运行 `pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts --grep "OpenCode Go DeepSeek"`。双技术栈用例使用隔离的 TypeScript/Node 与 Python 工程，冻结测试和配置，真实模型诊断受控缺陷、实现跨文件需求；独立驱动只批准原测试命令，核对磁盘、Git Diff、退出码、工具与审批记录并保存截图。它们是可重复的受控项目验收，不是发现仓库新缺陷；Python 需可执行环境，`MCU_LIVE_PYTHON` 可指定绝对路径。另有真实路径校验源码用例：当前源码已修复时仅跳过该历史场景，可用 `MCU_LIVE_BASELINE_SOURCE` 显式重放；不影响双技术栈用例。凭据只从 `~/.pi/agent/auth.json` 运行时读取，不进入测试文件和证据。

门禁负向控制使用仓库外临时目录，在其工作目录调用仓库的 `tsx` 和检查脚本：有效公开清单应退出 0，缺文件、死链接/锚点、私有路径（含编码、大小写、`.env*`、嵌套运行目录）、重复清单及不支持的顶级文档应退出 1。来源门禁用合成来源条目与许可文件验证：缺目标、来源头或许可、错误提交、过期 Markdown 视图、重复 ID 均应失败。DSH 普通构建的来源负向控制在独立 Node 子进程中临时拦截 `fs.readFileSync`，只给一个清单输入追加合成字节，再导入真实 `build.mjs`：必须抛出 hash 不匹配，既有 `build.json` 不变；不修改磁盘上的 vendor 文件。不得为验证读取真实私有资料或使用真实密钥。

`dsh-branding.test.ts` 核对八语言实际导出字典与内部标识保留；`dsh-terminal-presentation.test.ts` 将适配输出交给原版终端卡模型，验证非零或未知退出码仍显示失败。命令已执行而非零退出属于终端结果，适配层保留 `isError: false`，由原版 `terminalFailed` 与退出码胶囊呈现失败；拒绝、超时、取消等执行错误沿用错误路径，不能仅凭 `isError` 判断命令成功。

工作区依赖门禁按 npm 包名归属检查子路径导入；临时夹具声明所属包时应退出 0，删除声明后应退出 1。`dsh-workspace-history.spec.ts` 覆盖已有历史的双工程冷启动、跨工程新建、原列表保留、直接打开非活动工程历史、重载与实际摘要时间。

`dsh-alignment-controls.spec.ts` 检查三档权限的确认/取消、原版推理 Default、反馈保存/恢复/撤回、消息计费与 composer 统计栏、分支截止与原历史、顶部视图与应用入口，以及统计表在常规和最小窗口中的数值完整性、步骤标签不重叠和横向滚动；执行使用可控 provider，不代替真实模型验收。`dsh-running-conversation.spec.ts` 验证回复中改变完全权限、steer 先于 follow-up 进入真实 Pi、提交回显清理、时间线区间重载一致和权限重启恢复。`dsh-queue-dock.spec.ts` 在第一轮挂起时连发三条排队消息，断言原版队列条出现（非「发送中」回声）、Host 队列镜像可见，并真实点击删除（该消息不进入历史）与插话（转 steering 通道、先于 follow-up 送达 Pi）。`dsh-session-chrome.spec.ts` 通过真实 Electron/Host 检查首条消息命名、原版菜单手动改名与重启后历史、权限往返、模型菜单、欢迎占位及原布局，检查 1024×768 与最小 860×560 窗口。与 `dsh-desktop-ui.spec.ts`、`dsh-workspace-history.spec.ts`、`dsh-terminal.spec.ts` 一起运行可覆盖当前 DSH 交互回归；使用可控 provider，不等同于新的真实模型验收。

只读子智能体由 `packages/runtime-pi/tests/subagents-delegation.test.ts`、`subagents-roles.test.ts` 和 `apps/agent-host/tests/coding-subagents.test.ts` 覆盖：子会话创建、真实 Pi 父→子报告、只读工具注入、未知角色、并发排队、父信号取消（运行中与排队中）、八轮硬上限、工程附加提示隔离、删除父会话清理子 transcript、父子路径链接拒绝、错误结果和 DSH `subagent` 卡片投影；在途创建关闭、父取消/关闭后重开与会话切换均不重投。另有协议与 renderer 回归验证同序号状态变化时会话流持续接收结果、切换会话清理实时状态、多字节正文裁剪保留身份和状态、任务与报告分别恢复。默认关闭路径、每轮最多 2 个调用、并发 1/2 的运行时限制及子会话写/执行/MCP 负向控制仍是必跑门禁；桌面 E2E 仍按显式请求规则执行。

`tests/subagent-evaluation*.test.ts` 覆盖父子用量分离、去重、失败/取消消费、未知统计、固定条件拒绝、交错配对、原始报告保留、取消/故障注入探针与合成工程完整性。`coding-subagent-security.test.ts` 实际尝试禁用工具、越界与保护路径读取，验证拒绝且父权限和文件不变。真实模型评估按[运行说明](development.md#子智能体灰度对照)显式执行；机械事实检查、可控 provider 和合成任务都不能代替复杂真实工程的报告质量与收益判断。

CI 的 `static` 检查格式、类型、依赖、来源、文档和凭据。Ubuntu 和 Windows 的 CI 执行 `pnpm test` 和构建检查，包括 DSH 构建。需要验证真实窗口时，手动指定 Playwright 文件或 `--grep`，或选择对应的 CDP、桌面冒烟和安装验收命令。入口见[桌面 E2E 手册](../apps/desktop/e2e/README.md#运行前提)。

## 知识运行时随包资源

`scripts/knowledge-resources.ts` 是随包资源的唯一构建与核验入口：`fetch` 按锁文件取回固定运行时与依赖轮子（哈希不符即拒绝），`stage` 生成安装布局并写清单，`verify` 核对清单、逐文件 SHA-256、未登记文件、入口/解释器/Skill/Schema、两级指纹、解释器隔离与固定入口离线调用；`--sample <local_only 样本>` 追加一次真实 `context`/`facts`/`assess`。失败按 `KNOWLEDGE_RESOURCE_ERROR <code>: <detail>` 输出并退出 1。

`MCU_KNOWLEDGE_PACK=1 pnpm desktop:pack:win` 在打包前核验暂存资源，打包后核验 `dist/desktop/win-unpacked/resources/knowledge`；`MCU_KB_SAMPLE_ROOT` 给出时安装产物核验也跑样本调用。普通 `pnpm desktop:pack:win` 不暂存、不要求也不内置知识资源，因此普通 Windows 交付不依赖设计仓或知识运行时。用随包运行时复跑协议层：设 `MCU_KB_KNOWLEDGE_ENTRY=<staged>/engine/knowledge/local_query/kb_local_query.py`、`MCU_KNOWLEDGE_PYTHON=<staged>/runtime/python.exe`、`MCU_KB_DESIGN_ROOT=<设计仓>`，再运行上表的 `knowledge-*.test.ts` 与 `coding-knowledge.test.ts`；用例仍从设计仓读 `local_only` 样本，样本不进安装包。

布局、固定版本、指纹与诊断码见[知识运行时随包交付](subsystems/knowledge-packaging.md#构建与核验)。断网且无全局 Python 的实机安装验收是独立验收项，未运行时必须连同产物哈希与复跑步骤一起记录；产物与哈希不进文档，按 `MCU_KNOWLEDGE_PACK=1 pnpm desktop:pack:win` 输出与安装目录 `resources/knowledge/manifest.json` 核对。

## 当前证据缺口

- DESK-06、DESK-07、DESK-08、DESK-09、DESK-11：已有单元或投影覆盖，未做桌面交互验收。
- DESK-10：已有历史记录覆盖队列条显示、删除和插话；故障恢复、Host 重启与重开、送达未知、失败日志重建和确认版本路径仍缺桌面 E2E。
- HAR-06：分析工具与固定条件清单有离线覆盖；[子智能体合成对照](research/2026-11-15-subagents-evaluation.md)不替代真实复杂工程的完整交错对照与质量验收。
- 子智能体：运行时与卡片投影有离线覆盖；合成工程真实模型 60 次对照和 7 项显式探针见[冻结实验记录](research/2026-11-15-subagents-evaluation.md)，未证明自主委派收益且报告质量未通过。DSH 卡片真实桌面交互、复杂真实工程的委派收益与报告质量仍缺验收；默认关闭。
- COD-10 / Windows 安装包：未运行安装包 E2E。
