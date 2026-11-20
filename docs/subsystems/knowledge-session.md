# 知识会话：主会话工具、上下文绑定与三层 Skill

本页定义任务 3 的 Host 模块：把任务 1 的本机查询协议和任务 2 的受管资产接入 Coding 主会话。查询语义、资产安装与受管原件读取分别见[知识资产](knowledge-assets.md)和执行器入口；Pi 资源加载见[Pi 运行时边界](runtime-pi.md#技能目录)。

## 受控启用

知识能力默认关闭。只有 `MCU_KNOWLEDGE=1` 时 Coding 组合根才注册 `mcu_knowledge`、追加三层 Skill 路径并读写知识绑定；其它取值或缺省时启动、工具集、Skill 目录、会话恢复和持久历史都保持原路径，不产生知识文件。

| 变量 | 作用 |
|---|---|
| `MCU_KNOWLEDGE` | `1` 启用；其它值关闭。缺省关闭 |
| `MCU_KNOWLEDGE_ENTRY` | `kb_local_query.py` 绝对路径（任务 1 固定入口）；打包后默认取安装目录清单里的入口，缺失时工具仍注册，调用返回 `knowledge_unavailable` |
| `MCU_KNOWLEDGE_PYTHON` | 解释器，默认 `python`；打包后默认取安装目录的受管运行时，不可用时只影响知识调用 |
| `MCU_KNOWLEDGE_ROOT` | 任务 2 受管资产根，默认 `<宿主目录>/assets`；缺省且无宿主目录时知识调用失败 |
| `MCU_KNOWLEDGE_CATALOG` | 目录模式登记文件；未配置时目录模式返回 `catalog_unavailable` |
| `MCU_KNOWLEDGE_SKILLS` | 三层 Skill 根；源码树缺省用 `apps/agent-host/resources/knowledge-skills`，打包后默认取安装目录 `knowledge/skills` |
| `MCU_KNOWLEDGE_MANIFEST` | 随包资源清单；给出时其分发指纹进入执行档案，见[运行环境指纹](knowledge-packaging.md#运行环境指纹) |
| `MCU_KNOWLEDGE_TIMEOUT_MS` | 单次执行时限，默认 30000，范围 1000–120000 |

打包后的默认路径由 Main 从安装目录清单注入；布局、固定版本与核验见[知识运行时随包交付](knowledge-packaging.md#资源布局)。

绑定与历史只落在工作区外：使用 `MCU_PREFERENCE_DIR/knowledge/`（由 Main 注入的 userData 目录）。缺少该变量或它位于工作区内时 `hostRoot` 不可用，知识调用返回 `knowledge_unavailable` 并给出原因；**不回退到工作区目录**，避免把绑定与历史交给模型可写的位置。此时启动、普通 Coding 与会话恢复仍正常。

## 工具契约

模型只调用一个只读工具 `mcu_knowledge`，只传 `mcu-kb-local-query/0.1` 的 `RequestArguments`（`operation` 加该操作的领域字段）。Host 负责固定契约号、`request_id`、上下文记录、资产路径、游标、证据原件映射和 `timeout_s`；模型参数里的未知字段、跨分支字段、越界页大小、非法句柄都在启动子进程前被拒绝。

| 操作 | 模型字段 | Host 侧行为 |
|---|---|---|
| `context` | `source`、`assessment_profile`，目录模式再加 `target`/`hardware_ref`，工程模式可给 `target_hint` | 解析工程绑定或目录登记，解析受管三元组，生成 `context_ref`，返回目标、Profile、`KnowledgeRelease`、基础快照、范围与执行档案 |
| `facts` | `context_ref`、`instance_ref`、`section`、可选 `limit`/`cursor` | 取事实投影，记账 `next_cursor`（坐标绑定上下文、实例、分区与页大小），累计已发出证据引用；候选路由仍返回结构记录，但 `gap_refs` 保留 `route_evidence_pending` |
| `assess` | `context_ref`、`instance_ref`、`assessment_profile`、`assessment_scope`、`proposal` | 为每个提议生成独立 `snapshot_ref` 并写入历史，调用判定执行器并原样保留 `known`/`unknown`/`conflict`/`unsupported`；候选路由不得升级为 `known` |
| `evidence` | `context_ref`、`evidence_ref` | 只解析该上下文已返回过的引用；知识证据按任务 2 的受管原件状态给出 `open_ref` 或仅定位 |

适配器回执进入模型前核对契约、`request_id`、操作与 `context_ref`；不一致按 `receipt_invalid` 拒绝。外层错误码直接映射为工具错误文本 `mcu_knowledge failed (<code>): <detail>`；内层判定结论不是错误。

## 工程绑定与历史工程

工程保存 `KnowledgeRelease`（设计契约 `mcu-kb-query/0.3`）与任务 2 的受管三元组，写入 `<宿主目录>/projects/<workspaceId>.json`。已登记的受管三元组必须与协议 `release` 对应（`release.package`、`release.ruleset_ref`、`release.sdk_binding_ref`）；规则集与 SDK 绑定允许为 `null`（未安装），硬件可单独登记并继续查事实，判定在缺少规则集时由固定入口返回 `package_unavailable`。`release_id` 与 `sdk_ref` 由设计字段校验。

- 相同 release、目标、基础快照只保留原修订号；任何实质变化递增 `revision`，旧句柄在下次使用或发布前按 `context_stale` 失效。
- 历史工程没有绑定文件时读取为未绑定，知识调用返回 `project_unbound`，普通 Coding 不受影响。
- 绑定文件损坏按 `project_binding_invalid` 失败关闭，不猜测、不修补。
- 用户确认导入或切换版本后由宿主调用绑定入口；宿主侧方法见下节，目前不新增 IPC 消息。

## 上下文生命周期

`context_ref` 由 Host 生成（`ctx_` 加 32 位十六进制），按发起会话保存在进程内注册表：绑定工程修订、目标、Profile、`KnowledgeRelease`、基础快照、分区、已发出的证据引用与游标坐标。

| 场景 | 行为 |
|---|---|
| 同会话同 release/目标/修订/Profile/基础快照重复建立 | 复用仍有效的句柄（热路径不重复生成）；缓存键包含基础快照内容指纹 |
| 取用句柄 | 重验会话归属、工程修订、目标、基础快照与生效资产；工程切换、目录登记基础快照变化或修订变化返回 `context_stale` |
| 跨会话或重开/跨实例 | 未登记句柄返回 `context_unavailable` |
| 资产被卸载或指纹不符 | `release_unavailable`，只影响当次调用 |
| 执行器返回后、发布前 | 复核取消信号、会话、工程修订与资产；不通过时丢弃回执并记录被抑制结果 |
| 轮次取消或超时 | 结束进程树并记录同一 `request_id`，不产生成功回执 |

## 资产解析

工程模式只经任务 2 的可见索引按完整三元组解析：硬件给出包目录，规则集与 SDK 绑定给出受管文件路径。硬件必须可解析；已登记但实际不可用的规则集失败关闭，未登记（`null`）时只缺该能力。解析结果同时核对清单声明与协议 `release` 的格式、结构 profile 和查询契约。0.5 清单可省略 `files[].bytes`，store 按暂存文件的实际字节推导，指纹仍按清单条目计算。

卸载复用任务 2 的 `removeAsset`，但引用集合由宿主收集：当前工程绑定、本工作区全部会话历史（含被抑制记录）与目录登记中的硬件/规则集/SDK 三元组都会阻止删除；仍在用的版本返回 `refused/referenced_asset`，不会先删目录再让工程查询变成 `release_unavailable`。

目录模式使用 `MCU_KNOWLEDGE_CATALOG` 登记的用户显式选择：固定引用、器件标识、包目录和可选规则集/SDK 文件。同一器件在同一引用下出现多条登记时按 `target_ambiguous` 拒绝，不按包 ID 回退到别的版本。

两种模式都不接受模型给出的路径；`host.assets` 完全由 Host 填充。

## 历史与重放

每次知识调用在 `<宿主目录>/history/<workspaceId>/<sessionHash>.jsonl` 追加一条记录：`request_id`、发起会话与轮次、操作、`context_ref`、工程修订、当时的 `KnowledgeRelease`、解析到的资产位置、交给入口的完整 `host.context`、宿主游标/原件映射、执行档案、原回执与 `published`/`suppressed` 结果。成功调用另在 Pi 会话写 `desktop.knowledge.record` 摘要，两者按 `record_id` 对齐。

历史重放按记录当时固定的三元组（不是当前工程绑定）重解析原资产，再用原上下文与参数重新调用固定入口：资产不再可解析返回 `asset_unavailable`，执行器/解释器/运行环境指纹与记录不符返回 `execution_profile_unavailable`，结果与原回执不一致返回 `mismatch`，一致返回 `matched`。`assess` 记录保存当时的 `proposal_snapshot_id` 并在重放时原样复用，因此成功判定不会因缺少提议快照变成 `assessment_input_missing`。因此工程切到 V2 后，V1 历史仍按 V1 资产与快照重放。重放不覆盖原记录；改用新环境属于新记录。安装资源的分发指纹随档案记录，覆盖受管运行时与依赖发行清单，见[运行环境指纹](knowledge-packaging.md#运行环境指纹)。

历史文件只追加 JSONL，单条回执可能很大。读取按尾部有界窗口进行（最多 4 MiB、500 条），窗口首行截断时丢弃该行，而不是因为文件超过上限整体返回空；卸载保护也会读取同一窗口取得持久引用。

## 三层 Skill

`apps/agent-host/resources/knowledge-skills/` 交付 `mcu-project-workflow`、`mcu-peripheral-config`、`mcu-clock-tree` 及各自 Reference。启用时该目录作为 Pi `additionalSkillPaths` 追加到既有 Skill 目录，正文与 Reference 都走现有 `read_skill`（按名称与相对路径），不另写资源加载；`skill_search`、目录预算与压缩续接行为不变。目录不存在时只有工具、没有知识 Skill，不影响启动。

## 宿主接口

`CodingService` 上新增可选方法（不新增 IPC 消息）：`knowledgeBind`（用户确认导入后绑定固定版本）、`knowledgeRemoveAsset`（宿主收集持久引用后卸载）、`knowledgeHistory`（按会话读原记录）、`knowledgeReplay`（按 `record_id` 重放核对）、`knowledgeAbout`（是否启用、Skill 根与启用配置）。未启用时分别返回 `undefined`、空数组、`undefined` 与 `{ enabled: false, skillPaths: [] }`。

## 真实包与规则集

工程模式已用真实 0.5 原型包验证：任务 2 导入硬件 `puya.py32f072e@0.5.0-review.2`（8 文件，`sha256:dcf9100a…`）、按 `implementation_registry_ref` 的规则集与 SDK 绑定，工程绑定后 `context`/`facts`/`assess`/证据都经真实固定入口，得到 LQFP64 引脚 42/43 与 8 MHz 工作时钟；两条 USART1 路由是 `candidate`，`facts/pins` 保留 `route_evidence_pending`，`assess` 返回 `unknown/route_evidence_pending`。测试另用临时 `source_checked` 副本验证 `known`、BRR 69 与独立 `snapshot_ref`；再导入改写版本号的 V2 后，旧句柄失效而 V1 历史仍按 V1 重放。同上下文提交第二组提议会得到另一个 `snapshot_ref`。

## 限制

- 冻结包 `knowledge/deep/puya.py32f072e/0.4.1` 的 `content_fingerprint` 与现行规范化重算不一致，固定入口会按 `package_corrupt` 拒绝；真实样本以 `knowledge/prototype/puya.py32f072e/hardware` 为准。
- 随包运行时与安装资源的布局、版本和核验见[知识运行时随包交付](knowledge-packaging.md)；断网、无全局 Python 的实机安装验收仍是独立验收项。
- 工程基础快照中的时钟、板卡与资源输入由宿主提供；读取工程文件、人员确认和切换 UI 不在本切片。
