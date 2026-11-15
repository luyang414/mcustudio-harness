# Coding 能力补齐：历史实施记录（2026-11-15 快照）

> 状态：历史快照，仅作历史参考，不构成当前需求或工程依据。

## Coding 能力补齐方案

本节是[待补齐需求](../product.md#待补齐需求)的实施安排与工程状态；需求和验收只在产品文档维护。实现状态按代码和本地自动检查记录，未运行的桌面交互或产物验收不会因单元测试、类型检查或构建通过而标为完成；历史查 Git，不另建计划、修订或验收台账。

### 接入基线与边界

桌面接入及本地证据见下表。单元测试、类型检查及构建只验证相应的代码和产物；默认 DSH 的真实窗口、模型开发和 Windows 安装产物需分别验收。

实现遵守现有架构：renderer 只使用受校验的 preload 能力；Main 解析已登记工作区、原生打开及用户设置；Host 管理 Coding 状态与副作用；Pi 日志、资源和续跑只能经 `packages/runtime-pi` 的项目接口访问。跨工作区搜索和引用由 Main 读取已登记工作区的只读 Pi 日志，不为候选启动 Host/Agent，也不接受 renderer 提供的日志路径；当前会话技能与历史由绑定的 Host 查询。结构化提问不得引入第二套 Agent Loop 或基础 Coding Verifier。

新增 RPC 同步修改 `packages/desktop-protocol/src/frames.ts` 的白名单与解析、`apps/agent-host/src/entry.ts` 的分派以及 Main / preload 桥接；新增 DTO 不携带 Pi SDK 类型。保留兼容入口的既有协议或提供兼容投影。`transport.ts` 只负责原 Remote 分派，查询、提问、改动与订阅逻辑按职责拆分，避免继续集中到单个适配文件。

| 接口边界 | 实施时固定的输入、输出与约束 |
|---|---|
| 会话只读查询 | 在 `packages/desktop-protocol/src/coding-query.ts` 定义并校验 `CodingQuery`，经白名单 `codingQuery` 调用。请求携带 `CodingActionContext`、查询种类及必要的会话 ID、正文、游标或上限，不接受日志路径；Main 只解析已登记且可见的资源，异步返回前再次校验调用实例与上下文。Pi 记录先转换为项目 DTO，再交给 renderer。 |
| DSH 搜索、技能与引用 | 搜索保留上游 `{ query }`、`{ items: [{ sessionId, snippet }], hasMore }`，本地回执可附 `scanLimited` 和 `readErrors`；技能按 `{ sessionId }` 返回原版 Skill 目录；引用按 `agentId` 和 `query` 返回带 canonical mention 的候选。搜索和引用只读遍历 Main 已登记工作区中的可见日志，展示 ID 继续通过工作区与会话 ID 映射，不能用裸 Pi ID 跨工程查找或启动 Agent。 |
| 历史与工具结果 | 历史接受 `beforeSeq` / `throughSeq`，返回 `cursor`、`records`、真实 `hasMore`。计划预览用首个持久化页面的 `generation` 固定后续读取范围：允许追加，拒绝已读前缀被重写。实时前插只读取已落盘的旧段。`toolResults/watch({ sessionId, seq })` 返回原版 `{ available: false }` 或 `{ available: true, value }` 流，内容仍是受限显示投影；完整内容通过 `recordContent` 独立读取。查询只接收当前上下文、事件 seq 和记录身份，每页至多 16,384 UTF-16 单元且不拆代理对，后续页绑定 SHA-256 正文 revision，追加允许、改写拒绝。恢复使用 Pi 原记录的无预览裁剪投影，不接受文件路径；扫描最多 64 MiB。聊天和轨迹原版席位经构建覆盖提供「查看完整内容」，阅读器只留当前页，支持前后翻页、复制当前页和关闭。切换 Host、工作区、会话或关闭后丢弃迟到回执，读取不重新执行工具。 |
| 问题与答案 | `codingAction` 增加结构化回答动作，绑定实例、工作区、会话、轮次、调用 ID 与问题修订；DSH 的 `userQuestions/answer` 及 `attachWait` 只适配该状态。答案校验问题 ID、选项、单/多选基数、自由文本与长度，一次提交须覆盖该次调用的全部问题；不复用执行审批。 |
| Git、撤回与设置 | Git 只读查询和已有撤回能力分别接入受校验的查询与动作；撤回仍由 Host 持有前后快照并重校验。设置文档由 Main 管理固定文件，使用仅含 `open` / `apply` / `refresh` 操作的白名单桥接，不接受 renderer 指定的任意路径；原版打开 Remote 成功时仍返回 `{ opened: true }`。 |

### 当前实现状态

产品目标与验收仍以[待补齐需求](../product.md#待补齐需求)为准。下表记录本分支代码接入和本地证据；自动化测试或构建不替代桌面交互、真实模型或 Windows 产物验收。

| 需求 | 当前实现 | 本地证据与未完成验收 |
|---|---|---|
| DESK-01 | 窗口与打包都使用 `lib/preload.bundle.cjs`，共享 helper 一并打包，只外置 Electron。`tsc -b` 检查同一入口源码，但输出到不同路径。 | `preload-bundle.test.ts` 在无窗口的受限环境加载实际入口并检查桥接。 |
| DESK-02 | Host 结构化问题支持一次性结算、等待、取消、超时和重启失效。DSH 可从完整投影重建继续回答的卡，已回答问题可从专用工具卡回看。 | `coding-questions.test.ts`、`desktop-actions.test.ts`、`desktop-projection.test.ts` 覆盖真实答案、继续回答与迟到回答。 |
| DESK-03 | Git 状态、暂存差异、未暂存差异和未跟踪文件统一限定在所选工作区。每轮开始记录 Git 基线，结束时把路径分为文件工具改动、本轮出现但来源不明、轮次开始前已有改动；只有文件工具可信快照可撤回。同一文件两次文件工具修改之间被命令或外部修改时标记冲突，保留首次备份但不自动撤回；预览后再次编辑同样按冲突处理。撤回预览分块核对内容，Main 用可信预览进行原生确认；Host 写入前再次核对会话、权限、快照和文件。切换上下文后的迟到回执只返回计数或结果状态。 | `coding-changes.test.ts`、`coding-workspace.test.ts`、`coding-revert-safety.test.ts`、`entry.test.ts`、`change-revert.test.ts` 和 `git-changes-panel.test.ts` 覆盖协议、分类、冲突、确认与回执。 |
| DESK-04 | 搜索 Main 已登记工作区内的可见标题和用户/助手正文，不启动 Agent。界面区分无结果、扫描到上限、部分日志无法读取和整体查询失败。 | `coding-session-queries.test.ts`、`desktop-actions.test.ts` 覆盖跨工程、限额和错误传递。 |
| DESK-05 | 目录来自当前 Pi ResourceLoader，显式刷新要求会话空闲。命令冲突按桌面实际命令、Pi 扩展命令及模板优先处理；`/skill:name` 可显式选择同名技能。失效技能保留草稿并提示。 | `session.test.ts` 覆盖别名、真实模型输入及失效；`coding-queue.test.ts` 和 `desktop-actions.test.ts` 覆盖刷新守卫和错误提示。 |
| DESK-06 | 引用候选限于 Main 登记工作区；发送前 Host 重新读取可见正文并附来源边界。 | 查询、发送和协议回归通过；未做桌面交互验收。 |
| DESK-07 | 工具轨迹可观察已留存结果；命令、编辑、写入和结构化提问使用原版专用卡，其他本地工具保留 Host 原名、参数、状态和结果供通用卡呈现。完整捕获输出可按会话恢复，执行器丢弃部分明确不可恢复。 | 观察、投影、持久输出和分页单测覆盖；未做桌面交互验收。 |
| DESK-08 | 固定设置文档支持打开、显式应用和备份后读取当前基准；每次读取编辑文件都限制为 1 MiB，说明文字不参与偏好校验。刷新时保留编辑备份，备份由用户管理。 | `settings-document.test.ts` 覆盖尚未打开、超限并发编辑、冲突、备份、连续应用和权限。 |
| DESK-09 | 流式快照复用已完成轮次，只发送消息和 journal 尾页。计划预览与旧轮次分叉统一使用持久化全局序号。分页默认 100、最多 200 条记录，单条 journal 上限 24 KiB；超大记录先去除重复流式副本，再按 UTF-8 字节保留首尾预览、工具身份和完整内容定位信息。超大来源结构退回通用文本预览，完整来源仍在原记录中；DSH 的消息数和轮次窗口是软目标。每进程的解析历史、投影索引均按条数和估算字节数淘汰。 | `coding-snapshot-projection.test.ts`、`coding-session-queries.test.ts`、`record-content.test.ts`、`record-content-transport.test.ts` 覆盖追加、分叉、身份、限额、Unicode 和迟到结果；滚动与位置保持仍待桌面验收。 |
| DESK-10 | DSH 显示恢复正文和实际送达状态。确认绑定版本，不自动重投或启动目标；同一会话可在确认后显式启动目标并恢复续跑，重启后重新核对。 | `coding-queue.test.ts` 覆盖真实 Pi 日志、确认和目标续跑；未运行桌面队列 E2E。 |
| DESK-11 | 可验证的旧文件/图片附件数据按当前 DTO 呈现，缺失或不支持时保留名称和原因。 | Host 附件与 renderer 投影单测通过；未做桌面交互验收。 |

按[检查矩阵](../testing.md#测试与检查)选择回归和构建验证；测试总数以本次执行结果为准。桌面交互、真实窗口和 Windows 安装产物需独立验收。

### 当前审查修复项

以下问题来自 `ac59993` 的代码审查；修复先增加能复现实际行为的无窗口回归，再修改对应实现。状态随当前代码和实际检查结果更新，不另建评审或阶段文档。

| 编号 | 问题与修复边界 | 状态 |
|---|---|---|
| R01 / P1 | 超大 journal 记录保留可读正文预览、合法 content、工具状态与身份，不整条替换为省略提示；命令保留真实退出码和执行目录，缺少退出证据时显示未知。 | 已修复；`desktop-projection.test.ts` 调用实际 Chat / Trajectory 转换器与原版终端卡验证超大记录及退出码 1、0、null。 |
| R02 / P1 | Host journal 的用户消息按 ID 关联 renderer 提交请求，保持全局序号且不改写 Host 数据。 | 已修复；`desktop-projection.test.ts` 覆盖初始快照与实时追加的 rpcId。 |
| R03 / P1 | 只读日志进入 Pi 父链遍历前校验完整图中的 ID、父引用和环路，保留旧格式迁移。 | 已修复；`session-history.test.ts` 用受时限保护的独立进程验证环路，核对文件未改写。 |
| R04 / P2 | 工具结果观察使用全局 journal seq；尾页外的单个结果通过受限只读历史查询获取。 | 已修复；`desktop-tool-results.test.ts` 覆盖 60 轮裁剪，`desktop-actions.test.ts` 核对旧结果读取不执行工具。 |
| R05 / P2 | 历史查询复用真实附件 metadata 类型，保持实时快照的原文字、文件卡和图片 ID。 | 已修复；`coding-session-queries.test.ts` 核对真实 Pi 格式的附件日志。 |
| R06 / P2 | 旧图片恢复保留同条消息的用户正文。 | 已修复；`coding-attachments.test.ts` 覆盖图片与文字同时存在。 |
| R07 / P2 | 队列最终日志写入失败时，保留实际队列并发布可确认的 failed 状态；确认仍须成功落盘。 | 已修复；`coding-queue.test.ts` 注入 ENOSPC，核对失败、磁盘恢复与显式解锁。 |
| R08 / P2 | 中断的 rebuilding 日志重开后，所有无法排除送达的目标均标为 delivery-unknown；完整失败日志保留可证明未尝试的条目。 | 已修复；`coding-queue.test.ts` 核对重开、确认版本与无自动重投。 |
| R09 / P2 | 兼容 Coding 撤回入口在执行前读取可信预览 revision，沿用 Host 冲突与权限校验。 | 已修复；`entry.test.ts` 通过旧 RPC 撤回真实文件工具改动。 |
| R10 / P2 | 本地偏好变化转发为 settings/document-updated，使共享 DSH 设置镜像重新加载。 | 已修复；`desktop-actions.test.ts` 核对事件；原生编辑器与实际主题交互仍待桌面验收。 |
| R11 / P2 | 查询 catalog 仅读取受限的注册索引，不预扫所有日志；按剩余字节、时间与取消预算读取所需日志，直接引用只读选中源。 | 已修复；`coding-session-queries.test.ts` 核对未登记日志不读取、单字节预算、期限与取消。 |
| R12 / P2 | 空会话标题命中遵守统一搜索 limit，并报告 hasMore。 | 已修复；`coding-session-queries.test.ts` 覆盖 101 个空会话和显式小上限，协议结果可正常解析。 |
| R13 / P2 | 别名和显式 Skill 调用在 prompt 前通过 Pi 解析器重新验证选中文件，保留命令及模板优先级。 | 已修复；`session.test.ts` 覆盖删除、无效 YAML、缺描述、改名及正常正文进入模型。 |

### 维护约束

桌面协议先验证请求和回执，再由 Pi/Host 提供真源，DSH 只做适配。`ask_user` 最多等待 5 分钟，回答结算为原工具结果；历史读取和结果观察不会重新执行工具。撤回只使用本轮文件工具的可信快照，保护 Git 暂存区；队列重开时递增失败记录版本并撤销旧确认。

搜索普通文字最多 256 字符、返回最多 100 个命中、摘要最多 500 字符；扫描限制为 32 MiB / 5 秒。引用候选最多 50 项，每条消息最多 4 个会话引用、每项最多 8 Ki 字符；发送前只重读所选来源的可见正文，排除隐藏提示、权限、目标与工具输出。

DSH manifest 标注 first-party 的文件没有上游原件，`sha256` 是首次纳入时的本地基线，`localSha256` 是当前版本；两值相同只表示自纳入后未变更。

设置文档遇到修订冲突时，先保存编辑器内容，再用刷新备份并读取新基准，手动合并。完全权限变更仍需原生确认，环境目录变更提示重启；有效偏好已写入而文档基准未更新时单独提示。

### 检查与交付顺序

先运行各工作项受影响的定向单元测试，合并后按[检查矩阵](../testing.md#测试与检查)执行 lint、完整类型检查、全量单元测试、应用构建和 DSH 源码构建，再核对包边界、依赖、来源、文档、凭据与补丁空白。来源变化同步 JSON/Markdown 台账及 manifest 的本地 hash；已通过且未受后续变更影响的检查不重复。代码、自动检查、真实桌面交互与 Windows 产物分别判定，不把其中一层替代另一层。

后续验收依赖顺序为 DESK-01 的默认/兼容入口与启动诊断，接着 DESK-02/03/10 的提问续跑、撤回冲突及队列恢复，然后是搜索、技能、引用、结果观察、设置、分页滚动与旧附件。桌面 E2E、CDP、真实窗口和安装包 E2E 只在用户明确要求时运行，本节不是运行授权；可控 provider、真实模型 COD-18 与 Windows 产物 COD-10 的证据独立记录。
