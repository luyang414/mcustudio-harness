# Pi 运行时边界

本页定义 `packages/runtime-pi` 对 Pi SDK 的唯一适配边界、语义事件、技能目录和压缩接入；进程关系与包职责见[总架构](../architecture.md#架构)。

## 所有权与恢复

循环、并行工具调度、SessionManager、ResourceLoader 和 Compaction 继续归 Pi，只有 `packages/runtime-pi` 引入 Pi SDK。现有 Pi 默认并行执行同一助手消息中的多个工具，不新增循环或并行执行器；兼容 task 的 ApprovalService、Verifier 和完成语义不随本页改变。语义事件记录审计元数据并关联 Pi 正文，不再复制一套完整消息历史；旧记录缺少采样不回填伪造时间。

当前代码已有四类上下文、来源持久化、技能目录与正文加载的区分，以及命令结果保存、`read_output` 和聊天/轨迹完整内容分页。Coding 通过 Pi 公开 provider 回调记录 `model.attempt.*`、`turn.*`、`tool.call/result` 语义事件；旧 `model.requested` 仍来自 `message_start`，仅作兼容，不作为请求起点。`read_file` 使用有界窗口，模型可见正文含真实路径、行号和继续读取位置。旧会话搜索仍保留原有 16 MiB/4000 项/1 MiB 单文件边界。

## 语义事件

经 Pi 公开的请求与响应回调采样真实边界，接入首个非空增量；真实请求回调不可用的 API 标为缺采样，不修改 SDK 私有循环或用 `message_start` 补造。Coding 的工具开始/结束落语义事件并附调用 ID、耗时、结果状态、退出码、结果字节数及参数摘要哈希，不记录凭据或复制正文；兼容 task 已由 ApprovalService 记录的事件不得重复。

轮次、模型步骤、失败重试和工具结果使用 `runId`、`stepIndex`、`attemptId`、`toolCallId`、`toolName` 关联；结果持久化后才发布可恢复的完成引用，只有开始事件的调用保持未完成/未知。旧日志读取保留旧 hash 链验证，不覆盖历史事件。

## 技能目录

技能目录优先去除重复结构和不需要发送给模型的绝对路径，保留完整触发条件；不以固定首句字符数截断描述。正文仍由 `read_skill` 或 Pi 显式展开按需加载，来源记录区分目录、正文和引用。目录裁剪和正文续接的开关只影响注入，准入检查仍执行。

## 压缩与会话

Pi SessionManager 是消息与模型上下文的真源，Host 快照只是投影；语义事件是审计/回放依据，不能用 Pi 会话日志替代。压缩默认值、`/compact` 调用条件和成功事件见[总架构的压缩说明](../architecture.md#架构)。

## 请求证据

每次用户轮有 Host `turnId`；实际 Agent 循环、逻辑模型步骤和模型尝试另用 `cycleId`、`logicalStepId`、`attemptId` 关联请求、响应、用量和工具。Pi `agent_settled` 后发布最终结算，重试中途错误不覆盖结果。模型请求的版本化证据（`packages/runtime-pi/src/request-evidence.ts`，`version:2`）记录最终上下文角色及内容块计数、系统分段名与内容摘要、有效工具 schema 的摘要、可用的历史叶和压缩条目；`systemVersion`（`context_with_system` 投影视角）与 `wireSystemVersion`（`before_provider_request` 发射视角）分别记录，二者格式本就不同，不得凭其不等判定重写，重写只由 `noteRewrite()` 显式登记原因。摘要密钥取自工作区外 `MCU_PREFERENCE_DIR` 的本地持久随机文件（不由公开会话 ID 派生），因此同一会话跨重启可比；未注入该目录时退回进程内随机密钥并标 `keyEpoch:'process-local'`，密钥轮换后旧版本显式标未知。`MCU_CODING_REQUEST_EVIDENCE_V2=0` 可回退到 `version:1`。区分配置路由与 assistant 报告的路由；请求证据不存 HTTP 正文、凭据、图片或工具参数（Pi 会话文件本身是消息真源，存有图片字节与工具参数）。压缩分别记录手动、阈值、溢出、未知原因与结果；仅有证据时记录实际压缩前值及估算后值，失败或取消不计作成功。
