# 厂商建工程与知识包管理实施计划

> 执行时按 `superpowers:executing-plans` 逐项验证。每个任务先固定预期和回归用例，再接入实现。

**目标**　在零知识包的桌面会话中创建可编译工程，并让用户在没有打开工程时也能搜索、下载和管理系列知识包。

**架构**　内置 `embedded-product-planning` 编排问答和创建，按完整料号加载厂商建工程 Skill。厂商资产和系列知识包各自版本化，工程创建与知识包安装共用现有的确认、校验和本机存储能力。

**技术**　DSH React 注册入口、TypeScript / Electron IPC、Pi Skill 目录、`project-generate/1`、`KnowledgeSkillStore`。

**依据**　[产品与验收](../../product.md)、[既有工程生成计划](2026-11-30-knowledge-pack-generator-plan.md)、[工程锁与轮次版本](../../subsystems/knowledge-skills.md#工程锁与轮次版本)。本计划调整既有生成计划中「随系列包装载生成能力」的首选路径，复用已有生成协议、预览绑定和已发布包的兼容路径。

## 首版范围

| 入口 | 首版交付 |
| --- | --- |
| DSH「新建」菜单 →「新建工程」，或会话自然语言 | 选空目录、会话问答、生成预览、确认卡和回执。样板为普冉 `PY32F072R1BT7-E / LQFP64 / HAL / MDK-ARM`。 |
| 会话「从示例工程创建」 | 从已选 SDK 的匹配清单或用户指定路径选取一个完整工程，确认后复制到空目录。首版用同料号、同库、同工具链的 Keil 例程验收。 |
| DSH 左栏「知识包」 | 全局列表，按厂商、系列分组，支持按厂商、系列或完整料号搜索，以及筛选已安装、从已配置源下载并安装、本地 ZIP 导入。 |
| 右栏「项目」 | 显示本工程的版本绑定，支持选择已安装版本、换版和解锁。新建工程的入口迁入会话流程。 |

首版覆盖一个可编译组合。厂商 Skill 可承载多个库和工具链组合，具体器件的设备宏、内存、startup、linker 和 SDK 路径继续来自已验证的 profile 与实际 SDK。开发以桌面启动所在的主 checkout 为集成基线。跨仓库资产以固定源版本同步，保留来源和许可声明。

## 流程与状态

```mermaid
flowchart TD
  A["新建工程菜单或会话请求"] --> B["内置 Skill 补齐料号、库和工具链"]
  B --> C["匹配厂商 Skill、模板和 SDK"]
  C -->|支持| D["工程预览与确认"]
  C -->|可用示例| E["用户选择示例并预览复制"]
  E --> D
  C -->|缺 SDK 或缺匹配项| F["显示缺项和可用来源"]
  D --> G["创建、静态校验、记录来源"]
  H["左栏知识包页"] --> I["搜索、下载或导入、安装"]
  G --> J["在项目中选择知识包版本"]
  I --> J
  J --> K["按工程锁使用系列知识包"]
```

- 当前工作区为空时直接使用它。没有工程时，菜单复用目录选择和新会话入口。已打开非空工程时，让用户另选空目录。预览前可读取当前目录状态，候选来源限定在厂商条目、所选 SDK、已安装包和用户显式指定的路径。
- 「创建一个 MDK 工程」已包含工具链。第一张问答卡只补完整料号和库，工程名默认取目录名。缺 SDK 时展示可用来源，用户明确给出的路径优先，其次为用户已登记的适配 SDK 或已选包的随包 SDK。首版零知识包用独立 SDK 目录验收。
- `mcu_project` 保留 `plan`、`create`。预览返回目标、厂商 Skill 与版本、SDK 版本、文件摘要及 `planHash`。用户确认后 Host 复核实际输入。来源变化、目标变为非空或审批取消时结束本次写入，旧预览失效。
- 安装进入用户级内容库。生成时若用户已明确选用兼容知识包，可沿用创建后的工程锁和同会话绑定。单独安装发生后，项目绑定仍由用户从项目入口选择，版本变动按现有轮次规则生效。

## 文件与职责

| 位置 | 职责 |
| --- | --- |
| 设计仓 `vendors/puya/project-generate/` | 维护厂商生成器与厂商共用模板，发布独立的厂商创建资产。原型的实编译基线来自旧 v3 生成的同料号空工程。 |
| Harness `apps/agent-host/resources/embeddedskills/embedded-product-planning/` | 创建任务触发与 `references/project-create.md`，串接问答、预览、确认和回执。 |
| Harness `apps/agent-host/resources/embeddedskills/puya-project-create/` | 普冉 Skill、支持表、同步的运行时和模板资源。随桌面交付，空会话可按需发现。 |
| Harness `apps/agent-host/src/knowledge/session-project.ts` 与现有生成器服务 | 解析来源、计划与确认、写入工程配置和可选知识绑定。以工作树已验证入口对照主 checkout 增量接入。 |
| Harness `apps/desktop/src/knowledge-catalog.ts`、`knowledge-install.ts`、`main.ts`、`preload.cts` | 目录投影、下载及安装、无工程的全局 IPC。 |
| Harness `apps/desktop/renderer/src/mcu/KnowledgeLibraryPage.tsx`、`ProjectWorkspaceView.tsx`、`vendor/dsh-frontend/build.mjs` | 全局知识包列表、工程绑定、DSH 页签或菜单注册。 |

## 任务 1 · 提取并验证普冉厂商创建资产

- [ ] 在设计仓将经 Keil 实测的 Core 骨架和原生 Keil 工程模板归到厂商生成器资产。复用现有 profile 的 `parts`、startup、linker 和 SDK 约束，从新目录选取该模板。厂商支持表以完整料号及 `library + toolchain` 匹配。共用模板只有一份，变更文件清单和模板版本进入预览哈希。
- [ ] 在设计仓增加 `vendors/puya/project-generate/build-vendor-skill.mjs`，复用现有打包器输出 `puya-project-create/`，包含 `SKILL.md`、模板、筛选后的 profile、生成器、版本和来源清单。以可重现快照同步到 Harness，更新 `scripts/embeddedskills-files.json` 和对应来源记录。Harness 的日常构建从同步快照取资源。
- [ ] 使用独立 SDK 目录和新建空工程目录运行 `plan → create → verify`，对照现有 `vendors/puya/project-generate/tests/create.test.mjs`。用同一模板生成两个不同名称，断言相对引用全部存在，`main.c` 保留 HAL → RCC → GPIO 顺序，更改模板后旧计划失效。给出一个未验证的同厂商料号，断言返回 `not_covered`。
- [ ] 设计仓运行 `pnpm generator:test`。用实际 Keil 重编译生成工程，记录 UV4 退出码、原生日志中的错误与警告数、新产生的 AXF 和 HEX。

## 任务 2 · 从空会话完成创建或复制

- [ ] 以主 checkout 现有的 `apps/desktop/src/project-generator.ts` 和工作树的 `session-project.ts`、`coding-project-create.test.ts` 为对照，复用一个生成器执行入口。按完整料号和所选组合选择厂商 Skill。预览绝对路径由 Host 持有，模型提交料号、库、工具链、工程名及显式选定的来源。
- [ ] 在 `embedded-product-planning/SKILL.md` 添加「创建 MCU/MDK/Keil 空工程」触发项和唯一流程引用。`firmware-workflow` 保留构建入口，遇到创建请求链接回产品规划 Skill。先验证相邻意图，若运行时仍选错 Skill，再评估增加一句系统提示路由。
- [ ] 将示例复制纳入同一 `plan/create` 确认链。计划记录源目录、相对文件集合及内容摘要，排除构建缓存、用户布局和 VCS 元数据。校验 Keil 工程文件指向有效的输入，源工程依赖在所选目录内能解析后才提供复制。创建时对选定来源重算哈希，拒绝写入已被占用的目标。复用排他写入及失败清理，只回滚本次创建的文件。
- [ ] 工程生成回执包含来源、料号、封装、实际 SDK 版本与工具链。将它们写入现有 `mcustudio.json` 工程描述。厂商来源记 Skill 版本与模板标识，示例来源记 SDK 例程相对位置或显式选定目录。只有完成知识包绑定时写对应锁条目。
- [ ] 测试在零知识包注册表中提交「创建一个 MDK 工程」，验证问答只补料号和库，预览列明厂商来源。覆盖缺 SDK、无匹配、合适例程、非空目录、拒绝、预览过期、创建后打开工程以及已有 MDK 工程的编译路由。运行 `pnpm exec vitest run apps/agent-host/tests/coding-project-create.test.ts apps/desktop/tests/project-generator.test.ts apps/desktop/tests/project-config.test.ts`、`pnpm test:skills` 和 `pnpm verify:vendor`。

## 任务 3 · 全局目录与安装

- [ ] 消费设计仓打包输出的 `mcustudio-knowledge-catalog/0.1`。条目使用已有 `skill_id`、`version`、`target`、`distribution`、`content_fingerprint`、`archive` 和 `sha256`。目录按配置源读取，默认从本机安装记录构建可搜索列表。目录条目按包和版本合并安装状态，用户指定完整料号时用 `target.parts` 精确判断支持。普通搜索同时匹配标题、厂商、系列和料号。
- [ ] Main 下载到临时文件，按发布目录校验 ZIP 摘要，再用现有解包与检查流程验证 manifest 的身份、版本和指纹。通过现有安装确认将该检查结果绑定到写入，复用 `KnowledgeSkillStore` 的逐文件复核、原子写入和版本冲突处理。失败或取消时清理临时文件，保留现有安装。安装回执刷新全局列表和工程候选。
- [ ] 全局列表与安装 IPC 校验发起窗口及主 frame，适用于尚未打开工程的状态。工程绑定和解锁继续走已有的工程归属检查。目录的 `queryReviewed` 沿用展示语义，实际执行授信仍读取应用审阅表。
- [ ] 用可控目录源测试厂商名、系列与完整料号搜索，覆盖重复版本、下载失败、摘要不符、manifest 指纹不符、取消以及无工程 ZIP 导入。当前 PY32F072E 归档标记为 `local_only`，用本地 ZIP 或许可允许的内部验证源验收。用户可下载条目来自实际配置且允许分发的目录源。
- [ ] 运行 `pnpm exec vitest run apps/desktop/tests/knowledge-catalog.test.ts apps/desktop/tests/knowledge-zip.test.ts apps/agent-host/tests/knowledge-skill-store.test.ts`。核对安装前后工程锁与活跃会话快照跨工程保持原版本。

## 任务 4 · 接入 DSH 并验收闭环

- [ ] 在现有 DSH 左栏注册全局「知识包」页，沿用应用级导航、搜索框、筛选和列表样式。页面包含「全部／已安装」、厂商和系列分组、版本与安装状态、下载动作及「导入 ZIP」。空列表区分无安装、无匹配和来源暂不可用。当前工程绑定保留在右侧「项目」。
- [ ] 将「新建工程」接入 DSH「新建」入口，选择工程目标后复用会话，不保留独立建工程表单。支持在会话中自然语言发起同一流程。知识包页从任何会话进入，返回时保留当前会话和已经填写的建工程信息。
- [ ] 在 `apps/desktop/renderer/tests/knowledge-library-page.test.tsx` 覆盖未打开工程、精确料号搜索、安装取消和安装后刷新。在会话的验收用例中验证创建后可继续编译。把正式能力更新到 [产品与验收](../../product.md) 与 [桌面渲染器](../../subsystems/desktop-renderer.md)、[项目知识库 Skill](../../subsystems/knowledge-skills.md) 的对应章节。运行 `pnpm typecheck`、`pnpm desktop:dsh:build` 和 `pnpm verify:docs`。
- [ ] 桌面端到端按[仓库检查规则](../../testing.md#测试与检查)执行。在独立应用数据目录记录桌面实际启动源码路径、会话工具调用、包安装回执和 Keil 日志。原始输入使用「创建一个 MDK 工程」。

## 验收清单

| 场景 | 通过证据 |
| --- | --- |
| 零知识包建工程 | 确认卡前目标为空。确认后生成 Core、驱动与 Keil 文件，并写入工程描述。会话记录显示厂商 Skill 和实际 SDK，Keil 原生日志与 AXF/HEX 可复核。 |
| 示例创建 | 选定匹配 SDK 例程，预览后得到一个相对引用可解析的独立工程，实编译通过。 |
| 无工程管理知识包 | 全局页能按完整料号定位系列包，完成下载安装或 ZIP 导入，重开页面仍显示对应版本已安装。 |
| 创建后补绑知识包 | 项目页选择兼容版本；按工程锁在新轮次查询一次 TIM14，验证包版本及指纹。之前的构建和创建回执可读。 |
| 取消或来源变动 | 取消时目录仍为空。预览失效和安装校验失败都有明确回执，原工程、已安装版本和引用仍可读取。 |
