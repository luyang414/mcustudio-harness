# 知识库管理与新建工程实施计划

**目标**　从全局「新建」菜单或知识库条目打开同一个弹窗。用户选定知识包版本、型号、工具链和目标位置，桌面使用包内 SDK 匹配模板并展示预览。点击一次「创建」后生成工程，随后打开 MCU 会话继续开发。

**首版范围**　团队发布普冉器件知识包和工程模板，桌面按需下载 ZIP。知识包版本提供创建所用的 SDK。第二厂商、SDK 示例复制、独立 SDK 资产、本地模板导入、7z 和第三方发布纳入后续。

**入口**　[产品与验收](../../product.md)、[桌面呈现](../../subsystems/desktop-renderer.md)、[知识库 Skill](../../subsystems/knowledge-skills.md)、[生成引擎和工程骨架](2026-11-30-knowledge-pack-generator-plan.md)。发布接口及字段以 `mcu-studio` 提交 `0bce1cd4eccf7026c8d60bf0bc1372e953abd221` 中的 `docs/桌面资源发布设计.md` 为准。

## 1. 知识库与创建弹窗

- 保留 DSH 全局「新会话」、原快捷键、无障碍名称和工程组内新建会话。全局「新建」菜单增加「新建工程」。
- 工作区列表上方提供一个「知识库」面板，按「器件知识」「工程模板」筛选。两类资源各有版本和本地状态。支持创建的条目提供「创建工程」。目录离线时可浏览本机资源、导入知识包 ZIP 或目录，并使用已缓存的资源创建。
- 从「普冉 · PY32F072E」发起时预填厂商、知识包版本及已选料号，候选限于该包覆盖范围。工程模板条目预填模板，并按兼容的知识包和型号收敛选项。在线未安装的知识包也可发起。

| 表单字段 | 选择方式 |
| --- | --- |
| 厂商、器件知识包 | 按厂商筛选 MCU 知识包，显示版本、来源和本地状态。 |
| 具体型号、库、工具链 | 按包覆盖范围和模板支持组合联动。唯一候选自动选中。默认匹配基础模板，参考模板需要明确选择。 |
| 资料、SDK、器件 Pack | 知识包详情列出数据手册、参考手册、SDK 和器件 Pack 的实际版本。创建预览只读显示所用 SDK 与工具链要求的 Pack，区分包内附带与 Keil 编译前置。 |
| 模板 | 显示名称和版本。多个匹配项时由用户选择。包内 SDK 缺失或无兼容模板时提示缺项，用户可更换知识包版本。 |
| 父目录、工程名称 | 选择已存在的父目录并输入工程名称，预览最终路径。目标允许尚未存在或已存在且为空。 |

## 2. Main 预览、确认与生成

```mermaid
flowchart TD
  A["全局新建菜单或知识库条目"] --> B["新建工程弹窗"]
  B --> C["Main 准备软件包并生成预览"]
  C --> D["展示最终路径、所用版本和文件摘要"]
  D -->|点击创建| E["Main 消费确认、安装知识包并生成"]
  E --> F["校验通过后写工程配置并返回回执"]
  F --> G["Renderer 登记并打开工作区"]
  G --> H["开启 MCU 会话并展示创建回执"]
```

Main 进程内的创建服务持有预览、在途操作和回执，复用桌面已有的生成器接口调用受审生成器子进程。预览调用可在空桌面执行，目标路径由请求显式提供。Coding Host 仍通过工作区切换流程启动，工程创建完成后才使用新工程的 `workspaceId`、根路径与 `stateRoot`。

| 通道 | 输入与结果 |
| --- | --- |
| `previewProject` | 弹窗经 preload 传入父目录、工程名、完整料号、知识包版本、库、工具链与已选模板。Main 验证发起窗口和主 frame，解析实际包内 SDK，按需下载和暂存，调用生成器 `plan`。返回短期 `previewId`、有效期、最终路径、实际资源版本及文件摘要。下载阶段报告进度，支持取消，取消后清理暂存。 |
| `createProject` | 弹窗确认已展示的 `previewId`。Main 从该窗口的预览取回并消费原计划，报告安装、生成和校验进度，成功返回 `projectRoot` 和创建回执。重复提交关联同一次创建；对同一规范化目标的独立创建请求，服务只允许一个写入，其余返回目标创建中或目标已占用。 |
| `mcu_project` | 空工作区中由会话发起的创建仍用现有审批卡。共用解析、生成和校验逻辑，审批仍由 `activeTurn` 与 `ApprovalGate` 约束。 |

- 预览绑定发起窗口和主 frame、最终目录及其状态、创建参数、知识包与模板版本和指纹、生成器入口摘要、包内 SDK 输入及 `planHash`。字段变化、取消、过期、窗口换绑或关闭、Main 重启使未消费的预览失效。创建前复核权限和实际输入，遵守全局只读限制。
- 预览以规范化父目录和单段工程名称计算最终路径，拒绝路径穿越、符号链接和 junction 跳转。已存在目标复核目录身份和空目录状态。目标缺失时保持缺失，确认后由 Main 排他创建并核对实际身份。失败仅清理能确认由本次产生且未被用户改动的文件和空目录。
- 生成器按固定的 `project-generate/1` 计划生成并静态校验。成功后排他写入 `mcustudio.json`，记录型号、封装、工具链、所用 SDK 和 `projectTemplate { id, version, contentFingerprint }`，在同一份配置中写入现有 `knowledgeSkills[]` 的 `skillId`、`version` 和 `contentFingerprint`，以及 `projectCreation` 成功回执。用 `KnowledgeSkillStore.updateProjectReference` 包住配置发布，以规范工程根下的 `mcustudio.json` 为目标更新现有 `references.json`。配置发布前登记 `pending`，发布后确认。中断后按实际配置复用 `syncProjectKnowledgeReference` 对账。配置已发布但引用确认失败时保留工程文件，重试引用对账和打开。

## 3. 知识包、模板与打开工程

- 缺少知识包时，Main 在预览阶段暂存下载并复用 `prepareKnowledgeSkillInstall`。它的已校验安装动作和清理归同一个 `previewId` 持有。扩展 `KnowledgeSkillInstallPreview` 和 `prepareKnowledgeSkillInstall`，从验包后的清单返回可选 `license`、`distribution`，从已校验的包内资料清单返回 `contents`。在线目录用于下载前展示，安装确认以验包后的字段为准。弹窗的资源摘要显示名称、版本、来源、分发和可用的许可说明及资料版本。一次「创建」确认同时消费安装与生成预览，从知识库页面单独导入时沿用现有安装确认。
- 创建先复核知识包指纹、`target.parts` 和实际器件封装，再将已准备的包登记到本机资源库。生成与校验完成前保留同一份暂存 SDK 输入，保持 `planHash` 一致。取消、安装失败或生成校验失败时，工程配置和绑定尚未发布。已安装成功的知识包可供重试复用。
- SDK 取自所选知识包清单指定的唯一包内 SDK 根目录，由生成器检查版本及所需文件。只复制工程用到的驱动、头文件、启动文件和链接输入等，保留随文件提供的许可声明。验收清理暂存区后编译。知识包详情中未声明的资料或 Pack 版本按缺失显示，Keil 安装与所需器件 Pack 在验收环境准备。
- 模板缓存在 `<MCU_PREFERENCE_DIR>/project-templates/<templateId>/<version>/`，暂存校验通过后以原子改名登记。首版本地列表可由已校验的清单得出。下载命中同 ID、版本、指纹时复用，内容冲突时报告错误。模板移除后已有工程可编译，模板资料缺失时允许重新获取对应版本。
- 成功回执交给 Renderer，调用现有 `ctx.workspaces.create({ path: projectRoot })` 取得 `workspaceId`，通过既有工作区桥接选择工作区并启动 MCU 会话。登记或打开失败只重试打开，按已落盘的成功回执和配置复核工程归属，生成只执行一次。
- 新工作区的 Coding Host 按 `mcustudio.json` 读取固定的知识包和模板版本，从模板库给该会话提供 `SKILL.md` 和清单声明的引用文件。`read_skill` 拒绝未声明路径。创建结果卡先展示，模型首轮从用户的开发请求开始。

在 `packages/desktop-protocol` 定义 `ProjectCreationReceipt`。Main 成功结果返回规范化 `projectRoot` 与回执，回执含 `planHash`、模板 ID、版本、指纹及来源、知识包 ID、Skill ID、版本、指纹、SDK 版本与包内相对路径、工具链和 `warnings`。成功回执存到 `mcustudio.json.projectCreation`，目录路径由 Main 按当前工作区解析。失败结果经 IPC 返回 `stage`、`message`、可用的计划摘要与警告，创建弹窗直接展示。登记或打开失败保留已生成工程的成功回执。

DSH 在工程会话顶部用一个只读结果卡展示回执。首次使用创建结果，重开时通过工作区项目视图读取 `projectCreation`。回执描述创建时的输入与结果，后续项目换包仍可看原始版本。旧工程或无回执工程省略该卡。

## 4. 实施顺序

### A · 实现 Main 创建服务

- [ ] 从 `apps/agent-host/src/knowledge/session-project.ts` 提取共用的解析、生成器调用和配置写入，使用桌面已有的 `project-generator.ts` 接口。弹窗通道与回执类型放入 `packages/desktop-protocol`，经 `apps/desktop/src/main.ts`、`preload.cts` 连接。通过 `apps/agent-host/src/knowledge/index.ts` 导出 `publishNewProjectConfig`，Main 从 `@agent-desktop/desktop-host/knowledge` 复用排他发布。
- [ ] 覆盖空桌面预览、窗口换绑与重启后旧预览失效、重复确认、目录竞态、路径穿越与链接、取消和失败清理。

### B · 发布首版资源并迁移模板

- [ ] 从设计仓 `vendors/puya/project-generate/` 打包普冉 ZIP，按后台设计落地模板清单、目录样例和包内 SDK 相对路径。用固定普冉组合及真实 SDK 执行一次发布前 `plan` 检查，记录结果。
- [ ] 在 `packages/desktop-protocol` 定义 `studio-asset-catalog/1` 的 `kind` 区分联合类型。桌面新增 `studio-assets` 目录解析模块，验证 `entries[]`，并把目录与本机记录投影成统一知识库行。旧 `knowledge-catalog.ts` 保留 `mcustudio-knowledge-catalog/0.1` 解析和既有下载调用。新目录接首方 HTTPS 附件和受控跳转，共用 ZIP 校验。覆盖两种格式、已发布过滤、同版本冲突、类别与标签。
- [ ] 在共享模板模块提供 `toGeneratorManifest(templateManifest): ProjectGeneratorManifest`，只接收已验包的模板。映射 `contentFingerprint → content_fingerprint`，复用完整 `generator`，保留入口摘要的 `sha256:` 前缀。Main 与会话工具共用适配，使用同一普冉样例跑通 `plan/create/verify`。
- [ ] 按后台设计将首版模板审阅记录加入 `apps/agent-host/resources/knowledge-reviews.json`。复用 `reviewedForGenerator`，传入模板 ID、版本、指纹与去掉前缀的入口摘要。`plan` 和 `create` 都要匹配。检查正式产物由 `defaultKnowledgeReviewFile()` 读取审阅记录，开发覆盖变量不作为发布验收前置。
- [ ] 让 `session-project.ts` 和 `project-template.ts` 从用户级模板库解析模板。迁出 `apps/agent-host/resources/project-templates/puya` 并更新打包清单，替换生产路径中的 `PROJECT_TEMPLATES` / `builtInProjectTemplate`。调整 `coding-project-create.test.ts` 使用受管模板夹具，验证从缓存或下载版解析。
- [ ] 将 `prepareKnowledgeSkillInstall` 的安装动作接入创建预览。验证仅使用包内 SDK、SDK 缺失或不匹配、取消和安装失败时无工程配置或绑定，暂存清理后生成结果仍可编译。覆盖引用确认中断后对账、卸载前显示绑定工程、确认卸载后工程显示缺包，以及同版本重新下载。

### C · 接入 DSH 与会话交接

- [ ] 在 `vendor/dsh-frontend/build.mjs` 保留 `KNOWLEDGE_PACKAGES_PANEL`，移除 `PROJECT_TEMPLATES_PANEL` 及旧 `pickDirectory → startSession(prompt)` 回调。合并两页的列表能力。在 `EntryMenuContent.tsx` 的本地桌面覆盖中接入「新建工程」，与知识库条目共用一个弹窗。保留 `SidebarRoot.tsx` 与工作区 `Rows.tsx` 的会话入口。
- [ ] 用回执完成工作区登记、切换和会话启动。替换 `coding-service.ts` 中 `mcu-project-puya` / `canReadPuyaSkill` 的硬编码读取。测试首轮可读实际模板、未声明文件被拒绝、打开失败可单独重试。
- [ ] 更新 `firmware-workflow/references/project-create.md` 和 `embedded-product-planning/SKILL.md` 的创建指引，使会话入口也按首版包内 SDK 和受管模板走，SDK 示例列入后续。资源路径以 `apps/agent-host/resources/embeddedskills/` 为基准。
- [ ] 交付时同步 [产品与验收](../../product.md)、[桌面呈现](../../subsystems/desktop-renderer.md)、[知识库 Skill](../../subsystems/knowledge-skills.md)、[架构](../../architecture.md)、[安全](../../security.md) 和 [测试与检查](../../testing.md#测试与检查)。记录结果卡的数据来源与重开行为、Main 创建职责、创建路径和链接检查、只读限制、下载复核以及交付证据。

## 5. 首版验收

固定 `PY32F072R1BT7-E / LQFP64 / HAL / MDK-ARM`、知识包内的 `PY32F072E_Firmware_V1.1.2` 和 `Puya.PY32F0xx_DFP.1.2.6`。测试记录填写实际知识包与模板版本、目录 URL、附件摘要和 Keil 版本。现有 `0.1.23` 标记为 `local_only`，可用本地知识包导入验证。在线验收需要团队发布带兼容 SDK 且允许分发的知识包。

| 场景 | 验收证据 |
| --- | --- |
| 空桌面创建并编译 | 使用空应用数据目录，从菜单进入。回执证明模板来自下载版本，SDK 来自所选知识包。一次确认且重复提交只生成一次。检查工程目录、分组、配置、创建回执、UV4 实际退出码、原生日志错误与警告数、AXF/HEX。暂存清理后可编译。 |
| 知识库入口与兼容提示 | 从未安装的器件知识条目和工程模板条目分别进入，验证预填、唯一匹配、多个模板候选、缺 SDK 或无模板提示及详情版本。参考模板仅由用户显式选择。一次确认前可看到所选资源的分发信息及存在的许可说明。取消或安装失败时无工程配置或绑定。 |
| 预览失效和路径变化 | 验证下载取消、窗口换绑、应用重启、目标原本不存在或已存在空目录、目标被占用或含链接。旧预览无法触发写入，同目标并发只生成一次，并发用户内容保留。 |
| 会话与重试 | 登记或打开失败时只重试打开。首轮可读取版本对应的模板 Skill，并按工程配置访问知识包。重开工程会话仍显示原创建回执，首个模型轮次来自用户输入。通用 Coding 的「新会话」及快捷键仍可使用。 |
| 目录和本机缓存 | 验证草稿、发布、下架，以及离线命中本地模板和知识包。验证旧目录下载、本地知识包导入、重开工程按固定版本查询 TIM14。模板移除后工程仍可编译，所需模板版本可重新获取。知识包卸载显示引用工程，确认卸载后保留工程引用并提示缺包。正式产物使用默认审阅记录完成模板校验。 |

实现后运行覆盖创建服务、IPC、资源库、归档与 renderer 的定向测试及 `pnpm verify:docs`。桌面端到端按[仓库测试规则](../../testing.md#测试与检查)执行。
