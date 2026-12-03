# Skill 分层与工程规则加载实施计划

> **实施时**使用 `superpowers:executing-plans` 按任务推进。每项以定向测试和实测证据作为交接条件。

**目标**　让新建工程的根 `AGENTS.md` 在模型实际请求中生效，让模板 Skill 的声明引用可读，并收敛 Harness、厂商模板、系列包与项目之间的重复指令。

**范围**　Harness 的 Electron Main、Coding Host、Pi 适配层与内置 Skill，以及 `chip-knowledge-design` 中的普冉模板和 PY32F072E 系列包。沿用现有建工程确认、模板准入和项目资源授权边界。产品与运行时依据见[产品与验收](../../product.md)、[知识库 Skill](../../subsystems/knowledge-skills.md)、[Pi 运行时](../../subsystems/runtime-pi.md)和[安全](../../security.md)。

## 工程规则和 Skill 的归属

| 位置 | 负责的内容 |
|---|---|
| Harness | 运行 Agent、发现和读取 Skill、组装上下文并调用工具。 |
| `embedded-product-planning` | 产品目标、需求拆解、跨模块阶段与下一步。单个外设的实施交给 `firmware-workflow`。 |
| `firmware-workflow` | 新建工程路由，外设分析、按需澄清、方案与实施，以及编译、烧录、观测和统一结果格式。优先找与本工程 SDK 版本及目标模式相符的例程，结合真实接线和资源约束适配。 |
| 工具链及操作 Skill | 具体的编译器、调试器、烧录器或串口操作和诊断。 |
| 厂商工程模板 Skill | 支持组合、骨架生成、模板声明的参考资料和初始工程约定。 |
| 系列知识包 Skill | 料号、封装、资源、SDK、例程入口和系列差异。链接通用流程与厂商模板入口。 |
| 工程根 `AGENTS.md` | 该工程当前的文件布局、外设归属、回调和构建登记规则。初始化后随工程维护。`CLAUDE.md` 继续作为 `@AGENTS.md` 兼容入口。 |
| Reference | 通过对应 Skill 按需读取的细节资料。清单声明只提供读取入口。 |

初始工程规则源于模板，生成后由项目维护。模板升级、重新安装或会话重开都保留工程内已有内容。通用流程使用已有工程的库类型、时钟和代码习惯，澄清仅向用户收集无法从工程与资料判定、且会改变方案或验证结果的信息。明确的小修改可直接实施，涉及多步或方案取舍时先给简短计划。

## 任务 1 · 修复模板 Skill 的声明引用读取

**文件**　Harness 的 `apps/agent-host/src/knowledge/template-store.ts`、`apps/agent-host/src/knowledge/session-project.ts`、`apps/agent-host/src/coding-service.ts`，以及 `apps/agent-host/tests/coding-project-create.test.ts`、`apps/agent-host/tests/coding-knowledge-snapshot.test.ts`、`packages/runtime-pi/tests/coding-resources.test.ts`。

- [x] 用同一个可复现模板夹具覆盖会话 `mcu_project.resolve` 选中的模板，以及 `mcustudio.json.projectTemplate` 绑定的模板。通过实际 `read_skill` 读取正文及声明的 `ide/project/AGENTS.md`，分别断言 `skill-body`、`skill-reference` 和预期文本。当前引用路径会被用作 Skill 身份文件，只有正文读取通过。
- [x] 将 Host 的两个模板入口收敛到 `template-store.ts` 的同一读取逻辑。返回的 `filePath` 指向已按清单验证的 `SKILL.md`，`text` 来自请求的文件，`read_skill` 的 `path` 和 `kind` 标记实际来源及类型。沿用 `readSessionSkill`、现有模板准入及版本绑定。Pi 用入口检查 Skill 名和调用资格，模板库检查正文与引用的清单范围及摘要。读取前解析实际路径，检查模板根边界，其中也包括引用的上级目录。
- [x] 补负向断言。覆盖未声明引用、越界路径、符号链接或 junction 指向模板根外、正文或引用被修改、模板版本或绑定不匹配，以及临时模板离开原选择轮次。链接用例让外部文件保持正确摘要，验证拒绝来自路径校验。读取引用后仍可按需读取正文，引用响应只记录 `skill-reference`，常驻上下文按原规则组装。
- [x] 运行 `pnpm exec vitest run apps/agent-host/tests/template-store.test.ts apps/agent-host/tests/coding-project-create.test.ts apps/agent-host/tests/coding-knowledge-snapshot.test.ts packages/runtime-pi/tests/coding-resources.test.ts`。以两条路由均能读取声明引用和负向用例拒绝为完成条件。

## 任务 2 · 将已验证的根 AGENTS.md 加入工程上下文

**文件**　创建与授权接入使用 `apps/desktop/src/project-creation.ts`、`apps/desktop/src/studio-project-runtime.ts`、`apps/agent-host/src/knowledge/session-project.ts` 和 `apps/agent-host/src/preferences.ts`。Main 和 Host 共用一份授权写入逻辑，沿用桌面 Host 的导出边界。上下文读取使用 `packages/runtime-pi/src/project-resources.ts` 和 `packages/runtime-pi/src/scoped-instructions.ts`，在 `coding-resources.ts` 的现有钩子上核对来源记录。

- [x] 建立两条创建路径的回归。使用含根 `AGENTS.md` 的生成器夹具执行预览、确认、生成、校验和配置发布后，再发 fake-provider 请求。桌面创建验证新会话首轮，会话内创建验证下一轮。以实际模型请求中的 `project_context` 为准，断言根规则正文恰好出现一次，同时核对来源记录。
- [x] 首次创建时验证内容。Main 和 Host 从各自保存的已确认预览读取 `plan.files[]` 与 `plan.inputs[]` 中唯一根 `AGENTS.md` 的普通文件输出摘要，优先使用 `renderedSha256`，未渲染文件使用 `sha256`。普冉现有骨架把它作为 `project-auxiliary` 文件，摘要已纳入 `planHash`，`verify` 会比对落盘结果。同计划的生成、校验和配置发布成功后，登记前复核规范工程根、文件路径、类型、大小及实际字节摘要。文件缺失、摘要无效、路径被替换或内容不符均跳过登记。授权证据只取自 Host 或 Main 持有的准入模板和当前已确认预览。
- [x] 后续使用时按路径授权。在工作区外现有的 `MCU_PREFERENCE_DIR/project-resource-grants.json` 中，以规范工程根为键，记录 `{ "path": "AGENTS.md" }`。无 `sha256` 的记录只接受精确的根 `AGENTS.md`，有 `sha256` 的记录继续走原有内容校验。显式无效的 `sha256` 仍拒绝。授权文件按规范根和相对路径合并，写入幂等。Main 与 Host 持共享锁读改写，通过同目录临时文件原子替换，保留并行写入的其他记录。授权文件损坏或不可写时报告登记失败。
- [x] Main 在交接打开工作区前完成登记。复用 Pi `context_with_system` 的工程规则组装，在每次发给 Provider 前读取当前正文。路径仍须解析到同一规范工程根下的 `AGENTS.md` 普通文件，拒绝符号链接、junction 和路径替换导致的越界，沿用现有大小和上下文预算。外部编辑器覆盖保存后直接使用新内容，摘要只用于记录实际注入内容和检测变化。`CLAUDE.md` 的 `@AGENTS.md` 导入保持对外兼容，MCU Studio 的自动授权只注入一次根规则。规则引用、Hook、项目 Skill 和其他文件沿用各自的准入，工具权限与审批仍由 Host 判定。
- [x] 已授权文件缺失时移除当前规则，并通过现有会话上下文提示说明根 `AGENTS.md` 未加载。复用已有来源变更记录反映正文更新或清除，避免 Pi 资源目录缓存产生重复或过期记录。登记失败在创建回执中提示，已生成工程保留，可打开和编译。本次可信预览仍在时允许仅重试登记并再次核对文件，失去证据则走现有显式审阅与授权。重开已有工程只读取有效授权。
- [x] 覆盖重开、普通编辑器和其他编码代理写入、覆盖保存、缺失提示、撤权、符号链接或 junction 替换、无授权旧工程、无 `AGENTS.md` 模板、创建取消或失败、预览摘要不符、并发和写入失败。用临时夹具模拟外部编辑，检查下一轮实际请求只有最新的根规则。保留旧摘要授权改动后失效的回归。另用不同厂商标识的模板夹具通过创建路径，确认实现依赖生成契约。
- [x] 运行 `pnpm exec vitest run apps/desktop/tests/project-creation.test.ts apps/agent-host/tests/coding-project-create.test.ts apps/agent-host/tests/coding-context.test.ts packages/runtime-pi/tests/coding-resources.test.ts`。引用读取用例复用任务 1 的夹具，验收以项目正文真实进入请求为准。

## 任务 3 · 去重和补齐工作流路由

**Harness 文件**　`apps/agent-host/resources/embeddedskills/firmware-workflow/SKILL.md`、重复的 `vendors/puya/SKILL.md`、`scripts/embeddedskills-files.json`、`scripts/skills-routing-fixtures.json`、`packages/runtime-pi/tests/skill-catalog.test.ts`。只在发现职责冲突、重复内容或断链时改动其他 Skill 或 Reference。

**设计仓文件**　聚焦 `knowledge/mcu/puya/py32f072e/skill/SKILL.md`、`references/project/`、`references/code-integration.md` 和系列 `README.md` 中已经确认的重复内容。普冉厂商模板沿用已有的生成工程规则，移除重复说明涉及模板引用时同步对应清单。

- [x] 先用 `pnpm skills:audit --json` 记录改动前的目录和路由快照。核对嵌套普冉 Skill 的调用、打包输入、文件及来源清单，确认有效入口是独立模板 Skill 后移除旧副本并更新清单。
- [x] 为 `firmware-workflow` 补「新建工程」「创建工程」中文触发词。保留现有产品规划、外设实施和工具链操作分工。已有规则可以从当前工程和 SDK 得到时直接采用，局部改动的测试范围按用户请求和实际改动决定。改动范围限于确认的重复及触发缺口。
- [x] 系列包的 `references/project/README.md` 保留 Host 调用的入口及系列参数、SDK 和模板选择信息。仅在 `new-project.md`、`existing-project.md`、`generator-contract.md` 与 `code-integration.md` 中整理实际重复的通用步骤。保留系列专有的 SDK 例程路径、驱动模块、已核对的资源限制和差异。去掉既有工程每次必编译基线和固定 `app_*.c/.h` 的通用指令。
- [x] 在 `skill-catalog.test.ts` 与路由夹具覆盖「在空目录新建 PY32F072E 工程」「做个串口打印中文」「把已有 USART1 的波特率改为 115200」「只看串口输出」「只编译当前工程」「规划采样、通信与低功耗三个模块」。新建能在可用目录或查询结果中发现 `firmware-workflow`，选型后用内置 Host 测试验证对应模板的实际调用。外设方案交给通用工作流，明确改动沿用已有配置，串口及编译保持单一请求范围，跨模块规划可发现 `embedded-product-planning`。沿用既有目录门禁，这六个场景的验收以可发现性和实际调用路径为准。目录快照用于检查意外变化，澄清是否得当由经授权的真实模型用例验证。
- [x] Harness 运行 `pnpm exec vitest run packages/runtime-pi/tests/skill-catalog.test.ts apps/agent-host/tests/embedded-skills.test.ts`、`pnpm skills:audit` 和 `pnpm test:skills`。设计仓运行 `pnpm knowledge:test`、`pnpm generator:test`、`pnpm docs:check`，使用 `pnpm assets:pack` 复查产物内的入口、声明引用与生成规则。内容发生变化的资产按现有版本和打包规则更新，Harness 测试夹具随产物更新。

## 任务 4 · 联合验收与文档同步

- [x] 确定性验收使用本次打包的模板和知识包，经桌面创建服务和 Host 的 `mcu_project` 验证创建及打开后的请求。保留包版本、`planHash`、`verify` 回执、授权的规范根及相对路径、`read_skill` 实际结果，以及修改规则前后实际发给 fake provider 的请求片段。重开继续使用同一份路径授权，文件编辑后使用最新正文。
- [x] 复用 `pnpm skills:eval --mode fake` 和路由回归，结合任务 3 的快照核对目录变化。以修改完成后的快照、确定性测试和包版本建立首个正式基线。
- [x] 依照[文档标准](../../AGENTS.md)，在 `docs/subsystems/knowledge-skills.md` 写清 Skill 路由与项目规则来源，在 `docs/subsystems/runtime-pi.md` 写清实际注入时机，在 `docs/security.md` 写清新建时的定向授权与后续变更行为。如需更新用户可依赖的能力和验收条件，落到 `docs/product.md`。运行 `pnpm verify:docs` 和 `git diff --check`，并核对改动只覆盖本计划范围。

### 真实环境验收

- [ ] 真实模型验证实际规则使用、SDK 例程选择和澄清时机。
- [ ] 桌面实际窗口验证新建、打开与重开，以及授权登记警告的交互。涉及固件执行能力时验证板上行为。

本次联合验收使用本地实际 7z 产物和 Fake Provider。真实环境验收按[检查矩阵](../../testing.md)中的授权要求运行。
