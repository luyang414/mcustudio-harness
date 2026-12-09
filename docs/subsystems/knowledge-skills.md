# 项目知识库 Skill

本页定义用户级知识库内容、工程锁、轮次版本、查询与取证。厂商交付约定见知识库源仓的《MCU Studio 资源交付标准》。

厂商仓发布符合本页契约的归档。Studio 使用归档中的清单、入口和文件摘要校验安装，并按工程锁加载相应版本及引用。MCU 系列基础包可声明空 `capabilities`，此时 `references/knowledge/coverage.json` 须有空 `items` 数组，表示尚无已验收的外设专项。

专项 `coverage.json` 声明 `basePackage` 时，归档须附原始 `references/knowledge/base-package-manifest.json`。安装核对基础包 ID、版本和清单指纹，再用基础清单核对继承文件。专项入口、范围、证据索引和目标实例的参数关联可随专项更新，原有文档片段保持为追加前的原始字节。

## 内容库

- 内容装在 `<MCU_PREFERENCE_DIR>/knowledge/skills/<skill_id>/<version>/`，工程只保存版本锁定。
- `registry.json` 登记安装指纹、许可、分发方式和 `integrity`；`references.json` 登记工程引用，活动轮次使用临时执行引用。
- 同一 `skill_id` 可并存多个版本；Pi 只拿到本轮工程锁选中的版本目录，不暴露用户库根目录。
- 安装来源包括本地目录、7z、ZIP 和用户配置的厂商源目录。厂商源可以是 HTTPS 厂商仓/目录地址，也可以是本地打包输出目录；远程源声明支持 7z 和 ZIP，本地源只接受源目录内的相对归档。在线下载匹配分发许可、包版本、内容指纹和归档摘要，再进入同一安装预览。确认后先复核 manifest 和全树哈希，再复制到 `.staging`、复验、原子改名；同名同版本不同指纹拒绝安装。
- `integrity: docs-only` 表示安装目录没有 OS 写保护；文档读取仍逐文件核对清单，查询执行由内存包保证。

## 工程模板库

- 工程模板与知识包分开存放：模板在 `<MCU_PREFERENCE_DIR>/project-templates/<templateId>/<version>/`，知识包在 `<MCU_PREFERENCE_DIR>/knowledge/skills/<skill_id>/<version>/`。
- `template-manifest/1` 声明模板 ID、版本、分类、支持组合、Skill 入口与引用、生成器入口、文件清单和内容指纹；安装前逐文件核对大小、SHA-256、生成器入口和内容指纹，额外文件、链接和路径穿越失败关闭。
- 模板按版本原子登记；同 ID、版本、指纹复用，同版本不同内容拒绝。移除模板不删除工程文件，已有工程仍可编译；重新预览需要重新获取对应版本。
- 独立模板默认通过完整性校验即可执行。部署可启用审阅模式，该模式在 `plan` 和 `create` 前复核模板 ID、版本、内容指纹与生成器摘要。[配置方法](../development.md#开发运行)知识包内的 SDK 由清单 `references/sources/manifest.json` 的 `contents.sdk` 提供，模板与知识包版本都进入创建预览。生成器声明 `dataSource: "knowledge"` 时，Main 将已校验的系列资料根通过 `--data` 传给生成器，预览、创建和验证使用同一目录。会话中的 `mcu_project` 也按厂商、系列、料号、包内 SDK 与支持组合匹配，将系列数据交给生成器解释。省略 `dataSource` 的已发布模板继续使用模板内的资料。

工程会话通过 `mcustudio.json.projectTemplate` 发现匹配版本的模板 Skill，在会话上下文提供名称与版本。`read_skill` 在会话选择和工程绑定两条路径均以 `SKILL.md` 验证身份，正文与 `skill.references[]` 逐文件核验后按需返回。审阅模式开启时额外复核模板记录。系列 Skill 通过本轮 `knowledgeSkills[]` 发现。

`embedded-product-planning` 负责跨模块规划，`firmware-workflow` 负责开发步骤和验证，工具链 Skill 负责具体操作。厂商模板提供参数组合和初始文件，系列包提供芯片事实、SDK 和对应例程，根 `AGENTS.md` 保存项目自己的代码组织和开发约定并随工程维护。模板生成根规则时，创建服务在校验和配置发布后按[项目资源授权](../security.md#会话上下文与资源)登记。

## 安装与使用

- manifest 必须声明 `skill_id`、`version`、`target`、`capabilities`、`license`、`distribution`、`files`、`content_fingerprint`；MCU 查询还需 `query.binding`。
- 安装校验通过即可读取文档。满足下述会话与权限要求时，按工程锁执行查询。`queryReviewed` 用于展示。知识包内的兼容生成器继续使用已有的审阅记录。
- 导入应用数据会保留已安装内容和指纹；安装事务恢复后的版本直接可用。
- 执行和生成前仍按 manifest 核对内容指纹、脚本哈希和实际文件；项目文件不能改变已安装内容。

- `manifest.generator` 为可选生成器段：`runtime`、`entry`、`protocol`、`engineVersion`、`entrySha256`、`profiles`、`data`。安装预览显示这些字段；未知字段不影响安装。
- MCU 会话的 `mcu_project` 以空工作区为目标，按料号选择已安装工程模板和覆盖该型号的知识包，或显式选择通过原有审阅的已安装兼容生成器。`plan` 固定目标、包内 SDK、工具链与文件计划，`create` 绑定本轮预览哈希发出确认。确认后复核目录、模板与知识包指纹、入口哈希与文件计划。
- 桌面和会话新建默认请求生成器复制包内 SDK 的完整 `Drivers/`。同一 SDK 的 `Middlewares/` 存在时纳入文件计划、确认摘要和校验，目录结构和随附许可随文件复制。模板继续提供初始编译清单。会话可显式请求 `driverCopy: need`。
- 生成器以 Electron-as-Node 启动，固定 cwd、无 shell、最小环境变量和超时；包内脚本不继承完整应用环境。
- 生成器的 `import` 默认 dry-run，只返回 `projectDescriptor`；应用写回必须携带预览时的 `mcustudio.json` 与配置器摘要，任一文件变化即拒绝，保留现有知识锁、时钟和未知字段。
- 工程通过静态校验后，创建服务排他写入 `mcustudio.json`：`projectTemplate` 固定模板 ID、版本和内容指纹，`knowledgeSkills[]` 固定选中的知识包版本，`projectCreation` 保存创建回执。新建工程与选中的知识包一次确认、一次写入；下一轮按工程锁读取。兼容生成器按已有版本引用登记。

## 工程锁与轮次版本

- `mcustudio.json` 的 `knowledgeSkills[]` 固定 `skillId + version + contentFingerprint`；同一 `skillId` 只允许一条。
- 锁定时校验 `hardware.part` 属于该 Skill 的 `target.parts`，且 `packageName` 等于该料号 `pins.json.package`；不匹配拒绝写入工程锁。
- 已有工程关联时事务同时登记本机工程引用，并原子写入 `mcustudio.json` 的 `hardware` 与 `knowledgeSkills[]`，同步已有的 `project.chip`。`projectCreation` 记录创建时的料号与封装。构建配置以实际 IDE 工程或构建清单为准。
- `hardware.part` / `hardware.packageName` 描述查询目标，`knowledgeTargets[]` 描述要覆盖的领域；三者不与锁混用。
- `mcustudio.json` 的可选 `clock` 节包含 `format: "mcu-clock-config/1"`、`part`、`packageName` 和 `values`。键是 `clock.json` 节点 ID，值是档位值或以 Hz 表示的源频率。`clock` 目标及 `hardware` 已登记的料号、封装必须与请求一致。硬件视图用已登记的 `clock.values` 经 `clock-resolve` 推导，缺少输入时显示未知。接入外设时，以当前源码和构建目标确认实际配置。
- 工程锁是当前知识包版本的唯一来源。排队消息在实际派发时读取工程锁并按新一轮目录校验 Skill 命令；`steer` 沿用正在执行的轮次。同一轮内固定知识包版本、料号、封装和默认时钟输入；开轮时没有默认时钟，该轮不补读之后写入的 `clock`。
- 新一轮发现工程锁变化时，在首个模型调用前同时切换 `SKILL.md`、知识技能目录、工具闭包和提示；当前轮不因中途切换版本而改包。空锁或无效锁同样在下一轮撤下旧的 Skill、查询工具和提示，不回退旧版本。
- 锁定版本缺失或指纹不符时，保留工程绑定并记录知识缺口。会话仍可发送消息，本轮只加载可校验的锁定版本，也不会回退到同名的其他版本。恢复同一版本及指纹后，下轮重新加载。
- 历史查询回执保留当时的版本与指纹；打开旧证据按回执读取，版本已卸载时明确不可用。旧会话文件中的 `desktop.knowledge.snapshot` 只作为缺少回执时的历史证据兜底，不参与新轮次、当前工程绑定或版本切换。

## 查询

- 模型从对应 `SKILL.md` 读取契约，通过 `knowledge_query({ skill, request })` 传包和目标标识。外设接入优先使用 `parameters`、`resolve` 和资源查询，再核对实际 SDK。`peripheral_config` 和 `peripheral_fields` 在普冉 PY32F072E 上作为 ADC1、TIM14 的试验入口。
- MCU 的 `rcc`、`resolve`、`verify` 查询在请求省略 `clock.values` 时使用匹配目标的工程值，保留请求显式传入的值。仅查结构可用 `rcc` 的 `includeFrequency: false` 并省略 `clock`。`clock.measured` 的实测值只用于当次查询，回执保留与工程推导值的差异。
- `pins`/`pin`、`rcc`、`nvic`、`dma` 返回的引脚、时钟、IRQ 和 DMA 结构化数据是这些事实的权威来源；不要求再查数据手册、SDK 头文件或启动文件复核。电气参数、时序、寄存器语义和 SDK 用法可查原文。结构化查询缺输入、未覆盖或报告冲突时，也可查对应资料。
- Host 只在可写、非计划模式的 `mcu` 主会话中为声明并提供查询脚本的已绑定包注册查询工具。混合绑定会标明支持查询的包和仅提供资料的包。资料包仍可读取 Skill、手册和 SDK。会话查询与工程预览共用执行器，选中资料包时返回 `knowledge_query_not_supported`。计算项按厂商包所覆盖的外设实例和模式选择。
- 请求的 `packageId`、`packageVersion`、`device`、`package` 必须与本轮工程绑定和 manifest 一致；`target.parts` 只证明包支持该料号。封装缺失返回 `knowledge_query_target_missing`，不借用同系列其他封装。
- 执行前读取 `query.cjs` 与 `references/knowledge/`，按 manifest 逐文件核对大小和 SHA-256，把内容交给子进程的虚拟只读文件系统；子进程不拿到用户库路径，也不允许 `child_process`、网络等模块。
- 校验后替换磁盘文件不会进入已构造的内存包；重新构造会因哈希不符失败。目录 ACL 不作为首版执行条件。
- 执行使用 Electron-as-Node、固定 cwd、无 shell、最小环境变量、超时、输出上限和进程树终止。
- 执行期间每 200ms 复核 registry revision 和内容指纹；版本被替换或卸载后终止子进程、丢弃未发布回执，返回 `knowledge_query_revoked`。
- 回执外层 `status` 只做协议校验；`not_covered`、`missing_input` 等内层状态保留，不转成工具错误。

## 取证

- `find_files`、`search_files`、`read_file` 接受 `knowledge://<skillId>/sdk` 和 `knowledge://<skillId>/manual`。Host 用本轮锁定的版本和指纹解析路径。SDK 路径对应受管源码，手册路径对应从 `chunks.jsonl` 投影的逐片段 Markdown 文件。
- `find_files` 按 glob 列路径，`search_files` 按字面文本检索并返回路径和行号，支持 glob 与大小写选项。用 `read_file` 从指定行读原文。回执中的 `sdk_path` 和 `line` 对应 SDK 文件和起始行，`chunk_id` 对应手册中同名的 `.md` 文件。
- 写入模式下，`write_file` 可用 `sourcePath` 代替 `content`。传入由 `find_files` 返回的完整 `knowledge://<skillId>/sdk/…` 路径，Host 按会话绑定校验 UTF-8 SDK 文件及其 SHA-256，并按普通工作区写入流程原样复制。回执记录知识包身份和来源摘要。
- 每次读取都按 manifest 核对实际文件大小和 SHA-256；内容被修改时返回完整性错误。搜索结果不伪造页码，当前 chunks 没有页码映射。
- 页面和会话读取引脚候选的证据数组及 RCC 的字段分组定位。带 `missing` 的字段会显示证据缺口。
- 在会话的 `knowledge_query` 回执上展开「手册与 SDK 证据」，历史回执也按记录中的版本和指纹读取。
- 硬件视图读取前和发布前都复核当前版本与指纹。在工程锁预览中，版本锁、料号或封装变化会使在途视图过期。
- SDK 扫描有文件数、字节数和命中数上限；超出时返回 `truncated: true`。可用 `path` 前缀缩小范围。
- 取证工具是只读工具，可在只读、计划模式和只读子智能体使用；`knowledge_query` 仍受执行门禁。

## 板卡证据

固件工程的 `mcustudio.json` 用 `boardBinding` 指向生效板卡和确认时的 MCU、封装、构建入口及目标。工程内 `.mcustudio/boards/<snapshot-id>/` 保留原始 `source.net`、`netlist.json` 和 `metadata.json`，以及选用的 `status-report.txt`。元数据记录解析器、导出范围依据和文件摘要。重新导入后保留旧快照，迁移工程时一起带上配置和快照目录。同一 `.mcustudio/` 根还承载内置技能的 `embeddedskills/` 运行数据，见[技能目录](runtime-pi.md#技能目录)。

每个工程保留一条生效绑定。输入为 Altium 整工程 Protel2，构建目标可选 Keil、IAR 的具名目标或 Makefile 入口的默认目标。

MCU 会话从用户送达的消息接收本机 `.NET` 路径，读取和解析成功后保留临时原始字节及解析结果。只读 `mcu_netlist` 分页查询这份预览的器件、物理引脚和对端。会话引用展开和工具参数都不能授权读取其他本机网表。`mcu_prepare_board_binding` 读取已确认 MCU 与构建目标，也可将选定字段发布为当前会话的内存提案。会话确认卡复用预览的原始字节与摘要，用户确认后由主进程发布工程绑定。

主进程核对网表位号、网表器件与封装、工程硬件和构建目标。构建目标的器件名可使用工程锁定的系列知识包 `references/knowledge/project/profiles/<series>.json` 中该料号和封装的 `device` 字段，读取时校验文件指纹。相同封装的不同器件号仍会提示冲突。

MCU 会话每轮校验引用、文件指纹、工程 MCU 和构建目标，轮内固定已读版本；用户在会话确认卡或网表预览弹窗保存绑定后，当前轮改用新绑定重新读取。只读 `mcu_board` 要求传入本次确定的构建目标，按物理脚返回网络、对端和原网表行号。结果带快照 ID、指纹和适用的会话知识包版本，便于追溯。快照丢失或指纹不符时查询返回不可用。原始快照只保存 EDA 导出的事实，知识包版次和现场接线随各自证据核对。

## 卸载与引用

- `references.json` 只记录 `project` 引用，条目包含 `opId`、`status(pending|confirmed)`、`pins` 和绝对目标；旧 `session` 引用在启动时清理。
- 工程 pin/unpin 写入 `mcustudio.json` 前先写包含旧版本和新版本的 `pending` 引用，写入后确认新引用；中断时 `pending` 保留，其他工程卸载仍会被阻止。
- 工程 pin/unpin 和知识库列表同步工程引用；项目文件手工改动在下次读取时对账。
- 轮次开始时为可用的锁定版本取得临时执行引用，直到轮次结束、失败、取消或 Host 退出后释放。跳过缺失或指纹不匹配的版本。其他引用写入错误会中止开轮并回滚已取得的引用。
- 全局「知识库」卸载前显示绑定该版本的工程。确认后可移除本机内容，保留工程锁与离线登记。执行时复核包指纹和引用。新增工程引用需重新确认，正在使用该版本的轮次结束后可重试。卸载事务写入 `removing`，重启后可恢复。
- 崩溃留下的 `pending` 引用按引用保留，宁可多拦一次卸载，不会少拦。

## 边界

- 首版不提供 `query.cjs` 的 OS 隔离；执行身份是当前用户，安装即表示允许使用已校验的包。
- 查询和生成器仍受内存包、脚本哈希、固定 cwd、最小环境变量和超时约束；内容变化返回 `skill_tampered`。
- 从没打开过的工程无法枚举引用；已打开工程在 pin/列表操作时补引用。
- 工程页不提供独立查询预览；会话回执的证据可在页面按回执版本打开 source 读取。
- 旧 `mcu_knowledge` / `mcu_reference` 不再注册；旧工具回执只读展示。受控外设写入 `mcu_peripheral_edit` 停止交付，旧回执仍可解码。
- 旧桌面 PDF 原件打开和旧工程知识绑定写入已停止；历史回执仍可查看。
