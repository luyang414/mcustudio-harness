# 厂商模式系列基础知识制作实施计划

**状态**　进入实施。本文确定首轮制作的覆盖范围、任务顺序和验收方式。

**目标**　用户在厂商会话请求制作一个系列的知识包后，Agent 按任务完成全系列基础知识，交付可复核、安装和查询的基础包。基础包通过验收后，再用同一份数据制作一个外设专项。

**架构**　软件从固定修订交付厂商仓模板。新仓默认使用已授权的仓内 `produce-mcu-knowledge`，由厂商随仓维护。旧仓可沿用随软件的制作 Skill。仓内 Skill 安排任务、检查回执并发起补证，厂商脚本提取原厂资料，公共工具按经独立确认的覆盖基准校验、构建和复核。知识设计仓维护默认规则、Skill、公共工具、模板和 Example。

**实现环境**　沿用 Node、pnpm、原厂资料解析脚本、`mcu-clock-tree/1` 和静态 Viewer。Harness 构建按根清单使用 Node ≥ 24.23.0、pnpm 12.26.0。

**依据**　沿用[厂商模式技术设计](../specs/2026-12-06-vendor-knowledge-production-design.md)的来源、证据和复核约定，以及[厂商仓计划](2026-12-07-vendor-workspace-bootstrap-plan.md)的独立仓和快照交付方式。本计划评审通过后，将首轮覆盖、试点用例和项目 Skill 交付方式同步到[产品基线](../../product.md#厂商模式首版)和关联设计。本文的试点章节采用已核实的板卡 VCP 接线。

## 1. 系列基础数据与外设专项

| 范围 | 所需内容 | 包内落点 |
| --- | --- | --- |
| 系列基础 | 所有完整料号、原厂产品表全部规格、各料号对应的封装映射和完整引脚、AF、附加功能及复用条件 | `products.json`、`package-pinouts.json`、`devices/<料号>/{info,pins}.json` |
| 系列基础 | 时钟源、选择、分频、倍频、总线和分支。公开的外设实例、门控、中断、DMA 映射 | `clock.json`、`devices/<料号>/{ips,nvic,dma}.json` |
| 系列基础 | 手册与 SDK 版本、出处索引、器件标识和内存、启动、链接、库与工具链资料 | `references/sources/`、`evidence-map.json`、`project/profiles/<SERIES>.json` |
| 外设与中间件专项 | 参数、初始化与配置指南、SDK 调用、板卡接线、用例、验证回执 | `ips/<外设>/`、`middleware/<组件>/`、厂商仓的任务与回执 |
| 固件工程模板 | 生成器、Core、IDE 布局与经验证的支持组合 | `vendors/<vendor>/project-generate/`，沿用独立归档和验收 |

表中数据文件默认位于 `references/knowledge/`。以 F072E 0.1.40 的实际目录为结构参考。外设实例清单和已知映射可用于基础查询，`coveredIpTypes` 只登记完成验收的外设专项。SDK 与工具链条目按实际来源登记，编译与实板结论由独立验收给出。

## 2. 一次发起，按任务产出

```mermaid
flowchart LR
    S["登记来源与范围"] --> P["产品规格整表"]
    P --> I["所有封装引脚与复用"]
    I --> C["时钟树与共享资源"]
    C --> G["SDK 与工程 profile"]
    G --> R["基础包构建 · Viewer 复核 · 安装查询"]
    R --> E["选外设与用例 · 针对性补证与验证"]
```

1. **登记资料和覆盖范围。** 记录版本、摘要、分发范围、预期的料号和封装映射，以及原厂表、页段和时钟图的定位。表格优先由 WPS 按单 Sheet 导出，保留工作簿和续表归属。转换器不可用或漏读时用本机 PDF 工具，必要时复核疑难页面。维护者对照原厂资料独立确认覆盖基准，再启动生产解析。
2. **解析产品表。** 逐规格还原合并范围、单位和脚注，给每个料号的每项规格挂原厂依据。产品表同时提供封装与外设资源任务的适用范围。
3. **解析引脚与复用。** 按物理脚位关联原厂焊盘和复用表，保留电源、地、附加功能、共享重映射和适用条件。对账跨页续行和每组封装映射。同名封装可对应不同脚位映射。
4. **解析时钟与共享资源。** 对照时钟结构图和寄存器说明记录节点、连接、可选项及适用条件。按料号归并原厂公开的外设实例、RCC、NVIC 和 DMA 映射。工程输入未知时保留拓扑并显示频率未知。
5. **建立 SDK 与工程 profile。** 从实际 SDK、设备头文件、器件 Pack 或官方工程定位可用组合，逐项核对引用路径。静态验证 profile 与料号、封装、SDK 清单的一致性。
6. **构建、复核、安装查询。** 逐项对账原厂覆盖范围，生成系列复核批次。维护者确认当前批次后归档，在 MCU 模式按指定料号和包版本验证基础查询。通过后选择首个外设专项。

所有任务在同一运行目录记录已用输入、产物和待处理项。切换会话时读取运行回执继续。人工节点集中在覆盖基准确认、确实影响结果的资料疑点和最终 Viewer 复核。首个外设和板卡在进入专项时确认。

## 3. 实施任务

### 任务 0　评审通过后同步产品与设计基线

- [x] 产品基线及设计采用厂商可编辑、需项目授权的制作 Skill，内置版为旧仓兼容入口。任务 A/B 定义 Studio 确认入口、权限边界和正式归档门禁。[产品基线](../../product.md#厂商模式首版)
- [x] F040E 首轮统一为全系列基础包验收，随后单独验收 `PY32F040R1BT7-E / LQFP64` 的板载 PY-LINK USART1 VCP。历史 USART2 样板、归档与外接 USB 转 TTL 回执用于 USART2 回归。[技术设计](../specs/2026-12-06-vendor-knowledge-production-design.md#f040e-试点输入) · [厂商仓计划](2026-12-07-vendor-workspace-bootstrap-plan.md)

### 任务 A　系列请求、厂商解析和续跑

**代码归属**　知识设计仓的 `tools/vendor-knowledge/{prepare,registration,request}.mjs`、`templates/vendor-knowledge/v1/workspace/knowledge/mcu/vendor/series/` 和 `tools/vendor-knowledge/tests/produce.test.mjs`。Studio 审阅入口由桌面 Main、preload 和应用自有厂商界面接入。工作区 Viewer 保留原件对照，确认留在 Studio 界面。

- [x] 加入 `--scope series` 和 `production.seriesParseEntry`，保留旧 `--part --package --task`。合成夹具的旧登记只有一个料号，系列请求包含基准中的两个料号及封装。基准与计划各在系列目录中登记，解析回执按步骤、稳定键、适用料号及出处与基准对账。CLI 摘要用于候选绑定。覆盖条目缺失、原件摘要变化、参数混用和以仓内确认文件发布系列候选均有负向用例。
- [ ] 从实际产品表和封装映射生成 `module.parts`，校验产出候选的数据与独立基准。合成夹具须验证两个料号及各自封装同时进入最终候选。
- [ ] `coverage-baseline.json` 是生产解析的独立输入。维护者在解析前对照原厂产品表、各封装脚位、AF 表、时钟图与 RCC 说明、共享资源和 SDK 范围，核对项目及适用料号。候选提取可用 WPS 单 Sheet、PDF 表格工具或人工整理。基准包括 `parts[]` 和按任务分组的 `items[]`，每项含稳定键、来源 ID、定位与适用范围。时钟部分分别登记节点、来源连接及选择档位。资料未知写入 `issues`，原厂明确不适用的项带出处。
- [ ] **可信确认入口。** Studio 厂商界面提供「审阅覆盖基准」。Main 读取工作区的基准和登记的原件摘要，将预览绑定到当前窗口、规范仓库根和系列。维护者在应用界面对照覆盖条目及出处，显式点击「确认基准」。Main 提交前重读并比对预览字节和实际来源摘要。取消、窗口变更或文件变化都中止确认。工作区 Viewer、仓内脚本和 Agent 工具没有创建确认的接口。
- [ ] **确认记录与权威状态。** Main 在内存中保存基准的确认快照，记录仓库身份、厂商/系列、`coverageBaselineDigest`、来源摘要、确认人和时间，生成 `coverageConfirmationDigest`。可将记录写入 Studio 用户数据目录的 `vendor-coverage-confirmations/` 供审计，文件仅供回看。Agent 和 CLI 只获得状态、摘要和依据位置，不能以提交记录文件、路径或摘要获得确认。首版同一 Studio 进程内可跨会话复用确认，重启后由维护者重新确认，可继续复用已通过摘要校验的中间产物。
- [ ] `coverage-plan.json` 引用已确认基准，按任务登记预期键和证据位置。正式请求绑定 `coverageBaselineDigest`、`coverageConfirmationDigest` 和 `coveragePlanDigest`。Studio 依据内存中的确认快照校验后向当前 Host 交付绑定，仓内 CLI 可使用该绑定准备候选。来源、基准或目标变动需重新确认。验证计划和结果同时漏掉一项时，仍按已确认基准报缺项。验证伪造仓内确认、直接写用户目录回执、跨仓重放、删改基准并重算请求摘要，均无法取得 Studio 正式制作确认。
- [ ] 运行目录保留 `parse-request.json`、`parse-run.json`、`parse-result.json`。每个 `steps/<id>.json` 含 `format: "mcu-vendor-step/1"`、`id`、`dependsOn[]`、`inputs[]`、`outputs[]`、`status`、`issues[]`。输入和输出条目用 `{ key, sha256 }` 标识，仓内产物附相对路径。摘要使用实际输入或产物字节的小写 SHA-256。输入记录该步所用的资料、登记和脚本及上游产物摘要。成功原子提交产物与回执；失败保留诊断；只有状态为 `ok` 且实际输入、依赖和产物摘要都匹配时可续用。
- [ ] 固定步骤依赖：`sources` 无前置，`products` 依赖 `sources`，`pins`、`resources`、`profile` 依赖 `sources` 和 `products`，`candidate` 依赖前五项。依赖摘要使用实际消费的产物与来源记录。修改引脚任务输入只失效 `pins` 与 `candidate`，修改 SDK 输入失效引用该 SDK 的步骤及下游。最终复核与安装使用新候选，候选变动触发重新复核。
- [ ] 运行 `pnpm knowledge:template:test`。验证无板卡、无外设任务的系列请求成立；重算计划摘要仍无法绕过基准；中断、输入变化和中间产物篡改能定位受影响步骤；既有外设请求仍通过。

### 任务 B　基础包校验、复核和归档

**代码归属**　知识设计仓的 `tools/build/{build,verify,pack-release}.mjs`、`tools/build/lib/production-review.mjs`、`tools/pack/pack-knowledge-skill.cjs`、`tools/vendor-knowledge/review.mjs`、`viewer/`，以及 `tools/vendor-knowledge/tests/review.test.mjs` 和 `tools/build/tests/`。

- [ ] 先用合成系列删除一个产品字段、一个 AF 和一条时钟连接各跑一次。覆盖校验应同时检查解析结果与组包后的实际数据，逐项定位缺失的原厂事实，追踪到对应来源及位置。同样检查料号封装对应、重复或超界的物理脚号、证据可解析性、时钟引用闭合和 profile 的 SDK 文件引用。
- [ ] **正式归档复验确认。** 新系列和专项的正式交付从 Studio 入口完成。Main 以随软件交付的校验器比对内存中的基准确认、实际来源、计划、最终候选和当前复核，按同一组已校验的字节生成归档。校验器使用冻结的基准条目独立检查正式包的事实集合。仓内 CLI 继续产出和测试候选。测试替换计划、候选或仓内校验脚本，验证最终导出仍由 Main 判定。正式确认与导出以实际工具隔离为前提，Windows `partial` 按实测报告。生产工具以当前用户权限无隔离执行，或环境无法保护应用确认边界时，本次只保留候选，待受控环境重新确认和验收。
- [ ] 系列基础包允许 `capabilities: []` 和 `coveredIpTypes: []`，两者一致表示尚无已验收的外设专项。逐料号验收 `info`、`pin`、`instances`、`coverage`，按适用范围验收 `rcc`、`nvic`、`dma`。参数相关的 `pins`、`parameters`、`guide`、`resolve`、`verify`、`calculate`、`peripheral_config`、`peripheral_fields`，在所请求的料号及实例未覆盖时返回 `not_covered`，已覆盖但缺工程输入时沿用 `missing_input`。基础 `pin` 查询仍返回物理脚及原厂 AF。校验器只对声明专项的料号与实例要求对应参数、指南和专项回执。
- [ ] 基础包必须包含 `coverage.json`，使用现有结构 `{"format":"mcu-coverage-sample/1","items":[],"gaps":[]}`。`coverage` 成功返回该结构，空 `items` 表示暂无已验收专项，基础数据的完整性由覆盖基准和 Viewer 复核验证。基础包缺失此文件或两处能力声明与覆盖项不一致时，构建校验失败。
- [ ] 在 `review.mjs` 系列批次输出完整 `mcu-clock-tree/1` 和节点、选项及连接证据，`viewer/app.js` 展示各时钟源、选择、分频、倍频、总线及消费者分支。可选外设高亮路径。无配置时展示拓扑与未知频率。保留旧批次的 `clock.path` 读取。用包含两个时钟源、分频及两个消费者的样例核对 Viewer 全图。以单条旧消费路径代替完整图时，基准对账应指出缺少的节点及连接。
- [ ] 新系列批次与基于系列基础包的专项批次采用 `mcu-vendor-review/2` 与 `mcu-vendor-review-confirmation/2`。批次 payload 加入 `coverageBaselineDigest`、`coverageConfirmationDigest`、`coveragePlanDigest`、`scope`，沿用 `requestDigest`、`resultDigest`、`candidate.contentFingerprint`。系列 `scope` 固定系列、料号与封装映射及确认章节。专项 `scope` 固定系列、料号、封装、任务 ID、实例、信号和用途，payload 另记录 `basePackageFingerprint`。上述数据进入 `reviewDigest`。确认记录保留 `reviewDigest`、对应范围与摘要、维护者与结论，打包重新计算并逐项核对。换计划、候选、基础包或专项范围后，旧确认失效。
- [ ] `review.mjs`、Viewer 与归档校验按 `format` 选择 `/1` 或 `/2` 的字段和校验规则，未知版本或混用批次与确认版本时拒绝。回归旧 `/1` 批次打开、对应确认重验和原归档；旧工具收到 `/2` 时提示使用更新版本。新系列和专项请求始终使用 `/2`。
- [ ] **正式归档必须携带 Studio 可加载的 Skill。** 知识包沿用 `mcustudio-knowledge-skill/0.1`，根入口 `SKILL.md` 的 `name` 与 `skill_id` 一致。工程模板沿用 `template-manifest/1`，由 `skill.entry`、`skill.name` 和 `skill.references[]` 声明入口、名称和引用。入口及引用实际入包，包含在文件摘要和内容指纹中。厂商仓的 `produce-mcu-knowledge` 用于制作，归档内的 Skill 用于 MCU 工程会话。[Studio 知识包与工程模板契约](../../subsystems/knowledge-skills.md)
- [ ] 运行 `pnpm knowledge:template:test`、`pnpm assets:test`。合成系列完成「候选 → 复核 → ZIP」，负向数据明确指出缺项并阻止归档，旧外设归档和复核回归继续通过。

### 任务 C　建仓生成规则与 Skill，接入厂商会话

**代码归属**　知识设计仓的 `templates/vendor-knowledge/v1/prototype/` 和 `tools/vendor-knowledge/export-workspace-template.mjs`。Harness 接入涉及 `apps/agent-host/src/agent-presets/index.ts`、`apps/agent-host/src/{coding-service,coding-system-prompt}.ts`、`packages/runtime-pi/src/session.ts` 的 Skill 合并，以及 `apps/desktop/src/vendor-workspace-{creation,ipc,snapshot}.ts` 的模板校验和项目资源授权。内置兼容 Skill 位于 `apps/agent-host/resources/vendor-skills/produce-mcu-knowledge/`。安装校验位于 `apps/agent-host/src/knowledge/skill-store.ts`。

- [ ] 将根 `AGENTS.md` 和 `.agents/skills/produce-mcu-knowledge/` 纳入模板快照。建仓生成两者并纳入厂商仓的版本管理。根规则写仓库职责、资料位置、通用约定和制作入口。Skill 主文件负责首轮六步、外设专项和固件模板三条流程，解析细节和命令放在 Skill 的 `references/`。`docs/vendor-production.md` 作为维护者入口，链接到同一份流程。另提供可按需复制到仓库根的 `CLAUDE.md` 轻量模板，指向同一份规则和 Skill。
- [ ] 在 `vendor-workspace-snapshot.ts` 的 `requiredFiles` 中登记根规则、Skill 和默认引用，将新版快照的 `toolsInterfaceVersion` 设为 `2`。Main 在验证新仓快照或完成用户确认的旧仓迁移后，按规范仓库根在 Studio 用户目录登记 `productionSkillMode: "project"` 和 `toolsInterfaceVersion: 2`。该登记独立于文件授权与 Skill 存在状态。采用状态缺失且能识别旧版接口时启用旧仓流程；无法确认时提示维护者登记。根 `AGENTS.md` 沿用可编辑规则授权，Skill 入口与默认引用沿用摘要授权。重新授权时沿用审阅流程。[项目资源授权](../../security.md#会话上下文与资源)
- [ ] 厂商预设只对 `produce-mcu-knowledge` 做以下选择。项目版完整且授权有效时，使用本仓版本。0.1.4 等旧仓尚未采用项目 Skill 时，使用随软件的兼容版本运行旧命令，明确显示来源和兼容范围。已采用项目 Skill 的仓库出现缺失、未授权、引用不完整或摘要变化时，提示修复或重新授权，暂停本次制作。两个分支都排除用户目录的同名制作 Skill。授权变化后在会话刷新时重新选择，读取正文或引用时继续校验。内置版本及原有其他 Skill 的优先级沿用各自的现有规则。
- [ ] 旧仓迁移采用一次手动比对与合入。维护者从新版快照合入根规则、Skill 和匹配的公共工具，保留本厂登记、解析脚本和历史批次，再确认项目资源授权并刷新会话。加载前核对项目流程与仓内工具接口是否匹配，旧会话可继续读取原有运行回执。
- [ ] 用「做这个系列」「给已完成的系列补一个外设」「做固件工程模板」验证三条流程。覆盖旧仓缺失时读内置版、项目 Skill 缺失或未授权时的提示、入口或引用摘要变化、重新授权后读到新版，以及用户目录同名干扰。回归其他预设的 Skill 优先级。通用模板使用合成器件，普冉数据只出现在试点验收。厂商尚无自己的生成器时，可先走系列基础包制作；工程模板按仓内通用骨架登记并验收自己的生成器。
- [ ] Example 增加先制作基础包、再新增一个外设专项的可运行路径。用 `pnpm example:verify` 生成两次独立复核的候选与归档，核对基础查询结果和专项覆盖差异，并保留现有工程生成静态检查。
- [ ] 安装校验允许 `mcu-series` 包使用空能力数组，其他包沿用当前能力检查。测试合法基础 ZIP 从临时资源库安装、绑定并查询，能力格式错误仍拒绝。知识库页与工程硬件视图保留系列资料和外设实例入口，未做专项的实例显示覆盖状态。核查已安装 F072E 的包、UI 与查询路径，以及同包多版本锁定的回归。
- [ ] 用打包命令实际生成的知识包和工程模板归档，在隔离资源库走 Studio 的安装入口。分别通过 `mcustudio.json` 的 `knowledgeSkills[]`、`projectTemplate` 绑定，再在 MCU 工程会话调用 `read_skill` 读取各自的正文和至少一个声明引用，核对内容来自已绑定的 ID、版本和指纹。知识包再通过 `knowledge_query` 完成一项基础查询。用缺入口、名称错配、引用缺失或摘要不符的归档验证失败环节和提示。使用 `coding-knowledge-snapshot.test.ts`、`coding-project-create.test.ts` 和 `studio-project-runtime.test.ts` 对应的安装及会话路径完成验收。归档只有通过本项才可作为交付件。
- [ ] 从知识设计仓的同一已提交修订运行 `node tools/vendor-knowledge/export-workspace-template.mjs --out build/vendor-series-template`，复核快照清单和导出版本。在 Harness 更新固定修订、清单摘要及资源。新仓使用新版模板。已有仓由维护者查看 Git 差异并选取要合入的模板变更，保留本厂规则、Skill 调整、系列登记、解析脚本与历史回执。
- [ ] 在 Harness 运行 `pnpm exec vitest run apps/agent-host/tests/agent-presets.test.ts apps/agent-host/tests/coding-agent-presets.test.ts apps/agent-host/tests/coding-system-prompt.test.ts apps/agent-host/tests/project-instructions-grant.test.ts packages/runtime-pi/tests/coding-resources.test.ts apps/desktop/tests/vendor-workspace-snapshot.test.ts apps/desktop/tests/vendor-workspace-creation.test.ts apps/desktop/tests/vendor-workspace-ipc.test.ts tests/desktop-pack-files.test.ts`，验证新仓加载、旧仓兼容、授权及软件打包。再运行 `pnpm exec vitest run apps/agent-host/tests/knowledge-skill-store.test.ts apps/agent-host/tests/coding-knowledge-snapshot.test.ts apps/agent-host/tests/coding-project-create.test.ts apps/desktop/tests/knowledge-zip-query-release.test.ts apps/desktop/tests/studio-project-runtime.test.ts apps/desktop/renderer/tests/knowledge-packages-page.test.tsx apps/desktop/renderer/tests/peripheral-view.test.tsx`，验证安装、查询、工程绑定和 UI。另验证主进程确认入口的接受、取消、篡改、伪造和重放路径。最后运行 `pnpm typecheck`、`pnpm build`、`pnpm verify:docs`。

### 任务 D　在普冉新仓重跑 F040E

**试点输入**　普冉数据手册 V1.2、参考手册 V0.2 和 SDK V1.1.1。原产物用作差异检查。从当前普冉仓用新工具生成独立运行目录。本任务中的量化预期来自当前原厂版本。

- [ ] 从「做这个系列的知识包」发起首轮。核对会话先登记原厂范围、列出六步任务，再按阶段产出。在引脚任务完成后用已保存的回执验证可续跑。交付时记录来源版本、步骤结果以及候选指纹。
- [ ] 从产品表 1-1 的 7 个完整料号和表 3-2 的对应列生成 `module.parts`，用独立确认的基准校验料号、封装名称和脚位映射 ID 的对应关系。表 3-2 的 5 组脚位映射（LQFP64、LQFP48、QFN48、QFN32 K2、QFN32 K3）均与表 3-3 至 3-6 对账。抽查上次漏掉的 PA9 `AF7 EVENTOUT`、`AF8 SPI2_MISO`，以及跨页首行、附加功能与同名封装差异。
- [ ] 在运行解析器前，从参考手册图 8-1 及 RCC 寄存器章节建立独立的时钟覆盖基准，按手册记录预期节点 ID、输入连接、选择档位与出处。维护者确认后，用它校验生成的振荡源、PLL、SYSCLK、AHB/APB 和消费者分支。移除一条支路做负向验证。核对各料号的共享资源和 profile，并验证无工程输入与提供有效时钟配置时的结果。
- [ ] 先在 Viewer 确认基础批次，再用实际 F040E 归档验证安装、工程绑定、`read_skill` 和按料号、封装与版本查询。回归错配、缺证、过期确认与 F072E 独立查询。后续工程模板归档交付时执行同一套安装及 Skill 加载验收。手动桌面检查按[测试执行规则](../../testing.md#测试与检查)安排，记录实际完成的证据。
- [ ] 基础包通过后，以其版本和指纹为输入制作 `PY32F040R1BT7-E / LQFP64` 的 USART1 VCP 专项。依据板卡指南第 9 页和实际接线核对 PA9/PA10 的 AF1，补齐参数、SDK 初始化、新验收例程与 Keil 目标。发布增量版本时复用基础事实并验证基础查询一致，既有工程可按原锁继续读对应版本。实板回显、工程模板、Keil 编译沿用[厂商仓验收计划](2026-12-07-vendor-workspace-bootstrap-plan.md)的独立回执要求，板卡用例以本轮核实的 VCP 为准。

## 4. 首轮通过条件

- 一个系列请求完成六步，有步骤产物可续跑。覆盖计划、解析结果和正式归档均按在 Studio 中由用户确认的独立基准校验，伪造文件不能取得确认。
- 新仓读取本仓授权的制作 Skill，旧仓用内置兼容版继续制作。项目 Skill 变动后可以明确看到状态并按授权流程恢复。
- 正式交付的知识包和工程模板归档均通过 Studio 安装与工程绑定，MCU 会话可读取对应版本的 Skill 正文与声明引用。
- F040E 在尚未验收外设专项时即可完成基础包的 Viewer 复核与 MCU 查询。完成真实资料与本机验收前，保留对应待验收项。
- USART1 专项基于已验收的基础包推进，专项覆盖有独立回执。完成普冉这条流程后，再评估第二家厂商接入。
