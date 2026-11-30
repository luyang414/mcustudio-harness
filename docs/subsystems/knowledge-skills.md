# 项目知识库 Skill

本页定义用户级知识库内容、工程锁、会话快照、查询与取证。知识包由设计仓生产 ZIP，桌面通过安装确认导入用户库。

## 内容库

- 内容装在 `<MCU_PREFERENCE_DIR>/knowledge/skills/<skill_id>/<version>/`，工程只保存版本锁定。
- `registry.json` 登记安装指纹、许可、分发方式和 `integrity`；`references.json` 登记工程、会话引用。
- 同一 `skill_id` 可并存多个版本；会话只把快照选中的版本目录交给 Pi，不暴露用户库根目录。
- 安装从本地目录或 ZIP 进入，先读 manifest 和全树哈希，再复制到 `.staging`、复验、原子改名；同名同版本不同指纹拒绝安装。
- `integrity: docs-only` 表示安装目录没有 OS 写保护；文档读取仍逐文件核对清单，查询执行由内存包保证。

## 安装与使用

- manifest 必须声明 `skill_id`、`version`、`target`、`capabilities`、`license`、`distribution`、`files`、`content_fingerprint`；MCU 查询还需 `query.binding`。
- 安装完成即可读取文档、执行 `query.cjs` 和使用 `project-generate.mjs`；不再要求单独的文档、执行或生成器授权。
- ZIP 或目录自带的 `queryReviewed` 只用于展示，不参与执行判定。
- 导入应用数据会保留已安装内容和指纹；安装事务恢复后的版本直接可用。
- 执行和生成前仍按 manifest 核对内容指纹、脚本哈希和实际文件；项目文件不能改变已安装内容。

- `manifest.generator` 为可选生成器段：`runtime`、`entry`、`protocol`、`engineVersion`、`entrySha256`、`profiles`、`data`。安装预览显示这些字段；未知字段不影响安装。
- 桌面“新建工程骨架”先执行 `plan` 并把回执缓存在主进程；`create` 只消费用户已看过的 `planHash`，不再在确认框前重新执行脚本。确认框显示该计划、SDK 根目录与版本、目标目录和工具链；确认后重新核对包指纹、入口哈希和 `planHash`，不一致即拒绝。
- 生成器以 Electron-as-Node 启动，固定 cwd、无 shell、最小环境变量和超时；包内脚本不继承完整应用环境。
- 生成器的 `import` 默认 dry-run，只返回 `projectDescriptor`；应用写回必须携带预览时的 `mcustudio.json` 与配置器摘要，任一文件变化即拒绝，保留现有知识锁、时钟和未知字段。
- 生成成功后由桌面把回执 `projectDescriptor` 原子写入目标工程的 `mcustudio.json`；目标已存在配置时拒绝覆盖。

## 工程锁与会话快照

- `mcustudio.json` 的 `knowledgeSkills[]` 固定 `skillId + version + contentFingerprint`；同一 `skillId` 只允许一条。
- 锁定时校验 `hardware.part` 属于该 Skill 的 `target.parts`，且 `packageName` 等于该料号 `pins.json.package`；不匹配拒绝写入工程锁。
- `hardware.part` / `hardware.packageName` 描述查询目标，`knowledgeTargets[]` 描述要覆盖的领域；三者不与锁混用。
- `mcustudio.json` 的可选 `clock` 节包含 `format: "mcu-clock-config/1"`、`part`、`packageName` 和 `values`。键是 `clock.json` 节点 ID，值是档位值或以 Hz 表示的源频率。`clock` 目标及 `hardware` 已登记的料号、封装必须与请求一致。硬件视图用 `clock.values` 经 `clock-resolve` 推导，缺少输入时显示未知。
- 新会话在创建时捕获工程锁；Host 启动预建的空白会话在用户首次领取时捕获。已开始的会话不因切版本或料号改变。
- 恢复会话读持久化快照；快照缺失时视为未绑定，不静默采用当前工程锁。分支以源会话快照为准。
- 快照中的版本缺失或指纹不符时，该 Skill 不进入会话目录；查询返回 `skill_unavailable`，不回退同名版本。

## 查询

- 工具：`knowledge_query({ skill, request })`。模型从该 Skill 的 `SKILL.md` 读取请求字段，不传路径。
- MCU 的 `rcc`、`resolve`、`verify` 查询在请求省略 `clock.values` 时使用匹配目标的工程值，保留请求显式传入的值。仅查结构可用 `rcc` 的 `includeFrequency: false` 并省略 `clock`。`clock.measured` 的实测值只用于当次查询，回执保留与工程推导值的差异。
- `pins`/`pin`、`rcc`、`nvic`、`dma` 返回的引脚、时钟、IRQ 和 DMA 结构化数据是这些事实的权威来源；不要求再查数据手册、SDK 头文件或启动文件复核。`knowledge_source_search/read` 只用于电气参数、时序、寄存器语义、用法、缺失输入、不支持路径，或结构化查询明确报告的冲突。
- 只在 `mcu` 预设、可写权限、非计划模式的主会话注册；`standard`、只读、计划模式和只读子智能体不注册。Host 在执行时复核快照、完整性和权限闭包。
- 请求的 `packageId`、`packageVersion`、`device`、`package` 必须与会话快照和 manifest 一致；`target.parts` 只证明包支持该料号。封装缺失返回 `knowledge_query_target_missing`，不借用同系列其他封装。
- 执行前读取 `query.cjs` 与 `references/knowledge/`，按 manifest 逐文件核对大小和 SHA-256，把内容交给子进程的虚拟只读文件系统；子进程不拿到用户库路径，也不允许 `child_process`、网络等模块。
- 校验后替换磁盘文件不会进入已构造的内存包；重新构造会因哈希不符失败。目录 ACL 不作为首版执行条件。
- 执行使用 Electron-as-Node、固定 cwd、无 shell、最小环境变量、超时、输出上限和进程树终止。
- 执行期间每 200ms 复核 registry revision 和内容指纹；版本被替换或卸载后终止子进程、丢弃未发布回执，返回 `knowledge_query_revoked`。
- 回执外层 `status` 只做协议校验；`not_covered`、`missing_input` 等内层状态保留，不转成工具错误。

## 取证

- `knowledge_source_search({ skill, scope, query, limit?, path? })`：`manual` 扫描 `chunks.jsonl`，`sdk` 扫描受管 SDK 文本，`all` 合并；返回 chunk 或 `path + line` 定位和片段。
- `knowledge_source_read({ skill, scope, chunkId? | sectionSlug? | path? + line?/offset?, limit? })`：手册按 chunk 分页，SDK 按行范围读取；支持 evidence-map 的 `sdk_path` 与 1-based `line`。
- 每次读取都按 manifest 核对实际文件大小和 SHA-256；篡改返回 `source_tampered`。搜索结果不伪造页码，当前 chunks 没有页码映射。
- 页面和会话读取引脚候选的证据数组及 RCC 的字段分组定位。带 `missing` 的字段会显示证据缺口。
- 在会话的 `knowledge_query` 回执上展开「手册与 SDK 证据」，历史回执也按记录中的版本和指纹读取。
- 硬件视图读取前和发布前都复核当前版本与指纹。在工程锁预览中，版本锁、料号或封装变化会使在途视图过期。
- SDK 扫描有文件数、字节数和命中数上限；超出时返回 `truncated: true`。可用 `path` 前缀缩小范围。
- 取证工具是只读工具，可在只读、计划模式和只读子智能体使用；`knowledge_query` 仍受执行门禁。

## 卸载与引用

- `references.json` 记录 `project` / `session` 引用，条目包含 `opId`、`status(pending|confirmed)`、`pins` 和绝对目标。
- 建会话、领取空白会话、分支先写引用，快照落盘后确认。删除单个会话或批量删除工作区数据时，先删除会话文件，再移除对应会话引用。
- 工程 pin/unpin 写入 `mcustudio.json` 前先写包含旧版本和新版本的 `pending` 引用，写入后确认新引用；中断时 `pending` 保留，其他工程卸载仍会被阻止。
- 会话快照同时写入 `stateRoot/config/knowledge-bindings` 侧车，Pi 会话文件尚未创建时也能在重建中沿用；首轮提交使用当前工程锁并持久化，包括空快照。
- 工程 pin/unpin 和知识库列表同步工程引用；项目文件手工改动在下次读取时对账。
- 卸载先收集引用；仍有工程或会话引用时拒绝，并列出目标。卸载事务写入 `removing`，重启后可恢复。
- 崩溃留下的 `pending` 引用按引用保留，宁可多拦一次卸载，不会少拦。

## 边界

- 首版不提供 `query.cjs` 的 OS 隔离；执行身份是当前用户，安装即表示允许使用已校验的包。
- 查询和生成器仍受内存包、脚本哈希、固定 cwd、最小环境变量和超时约束；内容变化返回 `skill_tampered`。
- 从没打开过的工程无法枚举引用；已打开工程在 pin/列表操作时补引用。
- 工程页不提供独立查询预览；会话回执的证据可在页面打开 source 读取。页面与 Agent 的 pin 或 target 不同时分别标注。
- 旧 `mcu_knowledge` / `mcu_reference` 不再注册；旧工具回执只读展示。受控外设写入 `mcu_peripheral_edit` 停止交付，旧回执仍可解码。
- 旧桌面 PDF 原件打开和旧工程知识绑定写入已停止；历史回执仍可查看。
