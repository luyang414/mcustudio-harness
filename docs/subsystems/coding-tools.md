# Coding 工具

本页定义 Coding 文件、搜索、读取和命令工具对模型可见的契约与预算；执行安全边界见[安全](../security.md#文件与执行)。

## 固定接口

| 边界 | 契约 |
|---|---|
| Coding 调用关联 | 使用 `runId`、`stepIndex`、`attemptId` 关联模型尝试，工具另带 `toolCallId`、`toolName`；同一步的失败重试有不同 `attemptId`。轮次结束只记录本轮状态，不产生任务已验收结论。 |
| 计时与用量 | 记录可用的 `requestStartedAt`、`responseReceivedAt`、`firstContentAt`、`endedAt` 及采样来源；本进程耗时用单调时钟，墙钟用于定位。`firstContentAt` 是首个非空正文、推理或工具参数片段，区别于响应头和空 start 事件；不将内容可见延迟冒充服务端精确 token 时刻。缺少采样时字段省略。服务商输入量按未缓存输入加缓存读写汇总，输出独立计数，surface/分类估算另列；重试尝试计数独立于有效上下文消息数。 |
| `find_files` | `find_files(pattern, path?, limit?)`，默认根为工作区 `.`，`pattern` 是相对该根的 glob，统一使用 `/` 且大小写敏感；`**/ui.cjs` 覆盖根与多级子目录。默认最多返回 200 个相对路径，最大 1000，数量到限明确不完整，不声称穷尽全仓库。 |
| `search_files` | 保留 `pattern/path` 兼容调用，增加 `glob/context/limit/ignoreCase`；默认正则、忽略大小写以保持现有行为，`context` 默认 0、范围 0–20，`limit` 默认 200、范围 1–1000，整数严格校验。`glob` 相对查询根。命中行带路径与从 1 开始的行号，上下文行与实际命中行区分；摘要数量是已返回命中数而非未知总量。 |
| 查找与搜索结果 | 可见文本与 details 同步提供 `status`（`complete`、`incomplete`、`unavailable`、`failed`、`cancelled`）、查询范围、`returnedCount`、`truncated` 和具体原因。无匹配是 `complete` 且数量为 0；部分结果保留，超时、输出上限、读取错误分别说明，取消不伪装无结果。正常忽略的依赖/隐藏文件属于已声明范围，不能宣称搜索了全部磁盘文件。 |
| 读取窗口 | 保留 `read_file(path, offset?, limit?)`，`offset` 从 1 开始，`offset/limit` 必须为正整数。文本与 details 同步返回 `path/startLine/endLine/eof/truncated/nextOffset`，只有确知时返回 `totalLines`；`nextOffset` 只在有后续内容时提供。单行过长、总返回预算与完整文件大小分别说明，不为计数强制全量读盘。 |
| `read_image` | `read_image(file_path)` 读取工作区内 PNG/JPEG/WebP/GIF，返回 `<path>…</path><type>image</type><content>…</content>` 文本 envelope 与 image block。扩展名只声明首选类型，实际格式按文件签名识别；无扩展名文件也可读取。单图最多 2 MiB，原始尺寸最多 4096 像素、1200 万像素，再由 Pi 规范化缩放。只有当前模型声明 image input 时才可执行；不支持图片时明确拒绝。路径、符号链接和受保护目录沿用 `read_file` 的工作区边界。 |

## 搜索与读取边界

- 兼容桌面的 `searchFiles` 扫描工作区文件内容，最多扫描 4000 个条目和 16 MiB，单文件上限 1 MiB。DSH 会话搜索读取会话日志，限额见[查询与限额](desktop-protocol.md#查询与限额)。
- 内容搜索使用结构化输出，保留 3 秒期限和 64 KiB 可见结果预算；预算到限时保留已有结果并报告不完整。`rg` 退出 1 映射无匹配，退出 2、进程不可用和取消分别映射真实状态；后端缺失不降格为成功空结果。
- 默认尊重 ignore 规则，额外排除 `node_modules`、`.git`、`.mcu-desktop`、`.env*`，不跟随符号链接或 junction。处理 Windows 大小写、路径别名和越界根；后端遍历与返回内容均不得绕过 `workspacePath` 的保护，仅在输出后过滤不算满足边界。受限模式下拒绝或取消不通过 shell 重试绕过。
- `read_file` 正文连同行号、路径头和分页提示合计采用 48 KiB 预算，为后续包装留余量，总工具文本不得超过后续 64 KiB 包装上限；多字节字符不能拆坏，超长行需明确标记未完整返回，不把被丢弃内容标成可恢复的完整行。
- `read_image` 的图片字节同样受工作区路径边界和图片预算约束；读取失败、格式不匹配、超限或不支持图片的模型都返回明确错误，不把原文件改写成文本或猜测图片内容。
- 只有知道还有内容时才给下一行 offset；遇到不能完整返回的单行时，明确当前限制与可用读取方式，不把“下一行”冒充当前行剩余内容。未知总行数省略；不能为展示总数偷偷读完整个大文件。取消、读取失败和越界拒绝采用原错误路径，不返回看似成功的空文本。

## 后台任务

`exec_command(run_in_background=true)` 沿用同一沙箱/审批判定、workspace 路径边界和真实执行器；需要确认时，审批卡显示 24 小时后台执行时限与 `job_output`/`job_kill` 提示。命令立即返回 `jobId`，进程生命周期由 Host 会话管理，最多 10 个活动任务。`job_output(job_id, wait?, timeout_ms?)` 按模型读取游标返回 stdout/stderr 增量，单页不超过 48 KiB；未读完时游标停在已交付正文之后，下一次继续读取，执行器丢弃部分明确标记不可恢复。`wait` 超时仍保留 running；`job_list()` 列当前会话任务；`job_kill(job_id, reason?)` 请求取消并立即返回，使用 `job_output` 或 `job_list` 确认终态。活动输出保留 256 KiB，命令退出码写入任务终态，输出正文按外部数据包装。会话关闭、权限降低和 Host 退出会取消并等待任务收敛，进程回收遵循[实际执行器的清理边界](../security.md#文件与执行)。知识包版本切换只重建 Skill 和工具闭包，同一会话的后台任务和 `jobId` 继续有效。

## 任务清单

`todo_write` 接受完整替换列表（最多 100 项，内容去空白后 1–500 字符，标题唯一，状态为 pending / in_progress / completed），仅实施模式注册；成功写入另存为 Pi 自定义条目 `desktop.todos`，Host 只从该条目恢复 `CodingView.todos`，不从助手参数回退，避免把拒绝、取消或复用 ID 的调用误判为成功。只有成功执行的 `todo_write` 才更新清单；压缩摘要未逐项保留清单时，从同一份 `desktop.todos` 元数据补回 8 KiB 有界清单，超限时由只读 `todo_read` 读取完整清单再更新。任务清单续接独立于 `MCU_CODING_SKILL_CARRYOVER`，Skill 正文续接开关不影响清单。实施模式的系统提示要求用 `todo_write` 跟踪多步工作，传入完整列表并保持顺序执行至多一个进行中项；计划模式不暴露该工具，计划正文只走 `exit_plan_mode`。

## 命令与输出

命令执行、输出保存、`read_output` 分页和进程清理的完整规则见[安全的文件与执行](../security.md#文件与执行)。
