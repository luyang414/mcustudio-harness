# Coding 协议与历史

本页定义 DSH renderer 与本地 Host 之间 Coding RPC、查询、历史分页和工具结果观察的契约；跨进程关系见[总架构](../architecture.md#架构)。

## 接入边界

实现遵守现有架构：renderer 只使用受校验的 preload 能力；Main 解析已登记工作区、原生打开及用户设置；Host 管理 Coding 状态与副作用；Pi 日志、资源和续跑只能经 `packages/runtime-pi` 的项目接口访问。跨工作区搜索和引用由 Main 读取已登记工作区的只读 Pi 日志，不为候选启动 Host/Agent，也不接受 renderer 提供的日志路径；当前会话技能与历史由绑定的 Host 查询。结构化提问不得引入第二套 Agent Loop 或基础 Coding Verifier。

新增 RPC 同步修改 `packages/desktop-protocol/src/frames.ts` 的白名单与解析、`apps/agent-host/src/entry.ts` 的分派以及 Main / preload 桥接；新增 DTO 不携带 Pi SDK 类型。保留兼容入口的既有协议或提供兼容投影。`transport.ts` 只负责原 Remote 分派，查询、提问、改动与订阅逻辑按职责拆分，避免继续集中到单个适配文件。

## 接口边界

| 接口边界 | 固定的输入、输出与约束 |
|---|---|
| 会话只读查询 | 在 `packages/desktop-protocol/src/coding-query.ts` 定义并校验 `CodingQuery`，经白名单 `codingQuery` 调用。请求携带 `CodingActionContext`、查询种类及必要的会话 ID、正文、游标或上限，不接受日志路径；Main 只解析已登记且可见的资源，异步返回前再次校验调用实例与上下文。Pi 记录先转换为项目 DTO，再交给 renderer。 |
| DSH 搜索、技能与引用 | 搜索保留上游 `{ query }`、`{ items: [{ sessionId, snippet }], hasMore }`，本地回执可附 `scanLimited` 和 `readErrors`；技能按 `{ sessionId }` 返回原版 Skill 目录；引用按 `agentId` 和 `query` 返回带 canonical mention 的候选。搜索和引用只读遍历 Main 已登记工作区中的可见日志，展示 ID 继续通过工作区与会话 ID 映射，不能用裸 Pi ID 跨工程查找或启动 Agent。 |
| 历史与工具结果 | 历史接受 `beforeSeq` / `throughSeq`，返回 `cursor`、`records`、真实 `hasMore`。计划预览用首个持久化页面的 `generation` 固定后续读取范围：允许追加，拒绝已读前缀被重写。实时前插只读取已落盘的旧段。`toolResults/watch({ sessionId, seq })` 返回原版 `{ available: false }` 或 `{ available: true, value }` 流，内容仍是受限显示投影；完整内容通过 `recordContent` 独立读取。查询只接收当前上下文、事件 seq 和记录身份，每页至多 16,384 UTF-16 单元且不拆代理对，后续页绑定 SHA-256 正文 revision，追加允许、改写拒绝。恢复使用 Pi 原记录的无预览裁剪投影，不接受文件路径；扫描最多 64 MiB。聊天和轨迹原版席位经构建覆盖提供「查看完整内容」，阅读器只留当前页，支持前后翻页、复制当前页和关闭。切换 Host、工作区、会话或关闭后丢弃迟到回执，读取不重新执行工具。 |
| 工具结果图片 | `CodingToolCallView.images` 只携带 `attachmentId`、媒体类型、字节数和宽高，不携带 base64；`imagePath` 是 `read_image` 记录的绝对路径。journal 的 `tool/result` 带原版 image block 和 `meta.path`，bytes 由 `session/attachment` 按 `tool-image:<anchor>:<index>` 从真实 Pi toolResult 历史校验后读回，重开和分页不重新执行工具。 |
| 问题与答案 | `codingAction` 增加结构化回答动作，绑定实例、工作区、会话、轮次、调用 ID 与问题修订；DSH 的 `userQuestions/answer` 只适配该状态。答案校验问题 ID、选项、单/多选基数、自由文本与长度，一次提交须覆盖该次调用的全部问题；不复用执行审批。 |
| Agent 预设 | `CodingView` 带活动会话已提交预设、可选名册、锁定/可复用状态和不可用原因；`CodingSessionSummary` 带已保存预设与不可用原因。`codingAction` 的 `createSession` 接受可选 `agentPreset` 和一次性 `reuseInitial`，`switchSession` 接受可选 `agentPreset`，`selectAgentPreset` 只修改当前空白会话；`switchSession` 对不可用目标返回 `agentPresetError`。DSH 的 `agentPresets/list`/`select` 只适配这些字段，发送等待绑定发起时 Host/工程/会话的已提交预设。未知、不可用和首轮锁定分别返回可区分错误。组合和失败语义见 [Agent 预设](agent-presets.md)。 |
| Git、撤回与设置 | Git 只读查询和已有撤回能力分别接入受校验的查询与动作；撤回仍由 Host 持有前后快照并重校验。设置文档由 Main 管理固定文件，使用仅含 `open` / `apply` / `refresh` 操作的白名单桥接，不接受 renderer 指定的任意路径；原版打开 Remote 成功时仍返回 `{ opened: true }`。 |

## 查询与限额

桌面协议先验证请求和回执，再由 Pi/Host 提供真源，DSH 只做适配。`ask_user` 不设超时，用户回答或取消前一直等待，回答结算为原工具结果；历史读取和结果观察不会重新执行工具。撤回只使用本轮文件工具的可信快照，保护 Git 暂存区；队列重开时递增失败记录版本并撤销旧确认。

搜索普通文字最多 256 字符、返回最多 100 个命中、摘要最多 500 字符；扫描限制为 32 MiB / 5 秒。引用候选最多 50 项，每条消息最多 4 个会话引用、每项最多 8 Ki 字符；发送前只重读所选来源的可见正文，排除隐藏提示、权限、目标与工具输出。

设置文档遇到修订冲突时，先保存编辑器内容，再用刷新备份并读取新基准，手动合并。完全权限变更仍需原生确认，环境目录变更提示重启；有效偏好已写入而文档基准未更新时单独提示。

## 工作区文件

文件查询绑定 Host 实例、工作区和会话，Main 与 renderer 都会拒绝上下文失效的读取。监听按路径轮询 stat。路径通过校验后若不存在，Host 返回带 `absent: true` 的独立回执。既有路径返回 `version`，删除和重建分别发布缺失与新版本。越界、受保护或无法 stat 的路径仍返回错误。监听可以等待同一工作区、同一会话的替代 Host 就绪，再重发 stat。切换工作区或会话会使原监听失效。

## 提交与队列

Coding 桌面提交以 Pi 会话 ID 和 `requestId` 绑定正文、附件回执和投递方式。Host 先把受理记录与有界资产写入 `<stateRoot>/submissions/`，再投递并用 Pi 用户条目中的提交标记对账。标记不发送给模型。前端用同一 ID 清除回显。同 ID 同内容重试只确认原受理，异内容拒绝，同文不同 ID 各自处理。仅旧回执协议按文本对齐。兼容 `desktop:prompt` 接收 `text` 与 `attachments`。

Host 在下一轮投递排队的完整输入，消费前重验附件。附件失效、损坏或重启后无法对账时显示待处理项，确认绑定恢复版本。重新投递须显式确认并保留附件要求。附件资产 15 分钟后不可投递。每会话最多 16 条未处理提交、1,024 条回执。纯文本正文随回执保留以供恢复，已处理回执保留 7 天。

纯文本插话走 Pi steering。带附件的插话返回 `attachment-steer-unavailable` 并保留草稿。尚未投递的 Host 排队项可编辑、删除或改为插话。交给 Pi 的插话不可逐条修改。
