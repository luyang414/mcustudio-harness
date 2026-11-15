# 工程理解与轨迹优化：历史实验记录（2026-11-15 快照）

> 状态：历史快照，仅作历史参考，不构成当前需求或工程依据。

## 工程理解与轨迹优化方案

本节落实[HAR-01–HAR-06](../product.md#工程理解与轨迹优化)，是现有主文档内的当前实施安排；计划落盘不代表完成，当前实现状态见本节末，不另建计划或评审台账。先完成可信计时与工具契约，再调整模型使用工具的指导，最后以同口径样本检验质量和性能。任务 1–6 的勾选项表示代码与定向回归已落地，不代表桌面交互、真实模型或 Windows 产物验收；仍待验收的部分见本节末与[测试与检查](../testing.md#测试与检查)。实施沿用当前分支，改动前记录基线，不自动提交、切换分支或执行真实模型请求。

### 基线与实施边界

已复核的历史单次样本中，DSH / 本产品墙钟为 214.35 / 424.44 秒，模型尝试数为 41 / 67，工具调用数为 73 / 111；本产品包含一次连接错误。最后一次服务商输入加缓存为 170,009 / 169,073 tokens，不能拿 DSH 的 surface 估算值与本产品服务商用量比较。两边分别采用 Responses / Chat Completions，因而该差距是观察结果，不是同 API 的因果实验或交付性能阈值。原始会话与私人报告不进入公开文档或测试夹具。

当前代码已有四类上下文、来源持久化、技能目录与正文加载的区分，以及命令结果保存、`read_output` 和聊天/轨迹完整内容分页；这些能力作为回归基线，不重复建设。Coding 现在通过 Pi 公开 provider 回调记录 `model.attempt.*`、`turn.*`、`tool.call/result` 语义事件；旧 `model.requested` 仍来自 `message_start`，仅作兼容，不作为请求起点。Coding 的 `find_files` 与 `search_files` 经受控 `rg` 执行，保留路径、大小写、glob、context、limit 和真实状态；`read_file` 使用有界窗口，模型可见正文含真实路径、行号和继续读取位置。旧会话搜索仍保留原有 16 MiB/4000 项/1 MiB 单文件边界。系统提示词已有索引/专项文档优先和不完整搜索警告，后续只补缺失的行为指导。

循环、并行工具调度、SessionManager、ResourceLoader 和 Compaction 继续归 Pi，只有 `packages/runtime-pi` 引入 Pi SDK。现有 Pi 默认并行执行同一助手消息中的多个工具，不新增循环或并行执行器；兼容 task 的 ApprovalService、Verifier 和完成语义不随本计划改变。语义事件记录审计元数据并关联 Pi 正文，不再复制一套完整消息历史；旧记录缺少采样不回填伪造时间。

### 固定接口与口径

| 边界 | 实施契约 |
|---|---|
| Coding 调用关联 | 使用 `runId`、`stepIndex`、`attemptId` 关联模型尝试，工具另带 `toolCallId`、`toolName`；同一步的失败重试有不同 `attemptId`。轮次结束只记录本轮状态，不产生任务已验收结论。 |
| 计时与用量 | 记录可用的 `requestStartedAt`、`responseReceivedAt`、`firstContentAt`、`endedAt` 及采样来源；本进程耗时用单调时钟，墙钟用于定位。`firstContentAt` 是首个非空正文、推理或工具参数片段，区别于响应头和空 start 事件；不将内容可见延迟冒充服务端精确 token 时刻。缺少采样时字段省略。服务商输入量按未缓存输入加缓存读写汇总，输出独立计数，surface/分类估算另列；重试尝试计数独立于有效上下文消息数。 |
| `find_files` | 新增 `find_files(pattern, path?, limit?)`，默认根为工作区 `.`，`pattern` 是相对该根的 glob，统一使用 `/` 且大小写敏感；`**/ui.cjs` 覆盖根与多级子目录。默认最多返回 200 个相对路径，最大 1000，数量到限明确不完整，不声称穷尽全仓库。 |
| `search_files` | 保留 `pattern/path` 兼容调用，增加 `glob/context/limit/ignoreCase`；默认正则、忽略大小写以保持现有行为，`context` 默认 0、范围 0–20，`limit` 默认 200、范围 1–1000，整数严格校验。`glob` 相对查询根。命中行带路径与从 1 开始的行号，上下文行与实际命中行区分；摘要数量是已返回命中数而非未知总量。 |
| 查找与搜索结果 | 可见文本与 details 同步提供 `status`（`complete`、`incomplete`、`unavailable`、`failed`、`cancelled`）、查询范围、`returnedCount`、`truncated` 和具体原因。无匹配是 `complete` 且数量为 0；部分结果保留，超时、输出上限、读取错误分别说明，取消不伪装无结果。正常忽略的依赖/隐藏文件属于已声明范围，不能宣称搜索了全部磁盘文件。 |
| 读取窗口 | 保留 `read_file(path, offset?, limit?)`，`offset` 从 1 开始，`offset/limit` 必须为正整数。文本与 details 同步返回 `path/startLine/endLine/eof/truncated/nextOffset`，只有确知时返回 `totalLines`；`nextOffset` 只在有后续内容时提供。单行过长、总返回预算与完整文件大小分别说明，不为计数强制全量读盘。 |

### 任务 1：校正语义事件与模型计时（HAR-01）

修改 `packages/runtime-pi/src/events.ts`、`session.ts` 和 `packages/runtime-contracts/src/index.ts`；按事件词汇变化同步 `packages/event-store/src/types.ts`、`schema.ts`、`replay.ts`。Host 与界面消费者为 `apps/agent-host/src/coding-service.ts`、`coding-snapshot-projection.ts`、`packages/desktop-protocol/src/journal.ts` 和 `apps/desktop/renderer/src/adapters/desktop-client/projection.ts`，只在投影确实需要新增字段时修改。

- [x] 先扩展 `packages/runtime-pi/tests/runtime-pi.test.ts`、`bridge.test.ts` 与 `apps/agent-host/tests/coding-usage.test.ts`：可控 provider 分别延迟响应、首个非空片段和结束；断言 start 空事件不能产生首内容时间，失败尝试与后续成功尝试不合并，旧日志缺字段保持未知。先运行相关用例确认当前映射无法满足新口径。
- [x] 经 Pi 公开的请求与响应回调采样真实边界，接入首个非空增量；真实请求回调不可用的 API 标为缺采样，不修改 SDK 私有循环或用 `message_start` 补造。Coding 的工具开始/结束落语义事件并附调用 ID、耗时、结果状态、退出码、结果字节数及参数摘要哈希，不记录凭据或复制正文；兼容 task 已由 ApprovalService 记录的事件不得重复。
- [x] 将轮次、模型步骤、失败重试和工具结果关联；结果持久化后才发布可恢复的完成引用，只有开始事件的调用保持未完成/未知。更新旧日志读取与事件覆盖说明；如新增事件类型，同步 schema 校验、回放与契约消费者，保留旧 hash 链验证，不覆盖历史事件。
- [x] 验证停止、网络错误、自动重试、并行工具以及重开后统计一致，回放不执行工具。运行 `pnpm exec vitest run packages/runtime-pi/tests/runtime-pi.test.ts packages/runtime-pi/tests/bridge.test.ts packages/event-store/tests/schema.test.ts packages/event-store/tests/store.test.ts apps/agent-host/tests/coding-usage.test.ts apps/agent-host/tests/coding-retry.test.ts apps/agent-host/tests/coding-snapshot-projection.test.ts tests/dsh-stats.test.ts`；若改 renderer 投影再加入 `apps/desktop/renderer/tests/desktop-projection.test.ts`。完成条件是一次可控多步会话只靠语义事件即可核对尝试、工具、结束原因与采样指标，正文仍通过 Pi 引用追溯。进入任务 2 前，在仓库外保留此时可恢复的基线构建、未提交补丁与配置摘要，供任务 6 对照；不通过自动提交保存，也不以旧历史样本代替新口径基线。

### 任务 2：路径发现与内容搜索（HAR-02）

修改 `packages/agent-host/src/workspace-search.ts` 和 `coding-tools.ts`；新增 `packages/agent-host/src/workspace-find.ts`、`workspace-rg.ts` 分别负责路径匹配与受控后端执行，复用 `workspace-path.ts` 的边界。新增 `packages/agent-host/tests/workspace-search.test.ts`、`workspace-find.test.ts`；现有回归在 `coding-files.test.ts` 和 `workspace-path.test.ts`。

- [x] 建立合成仓库夹具：多级型号目录、独立源码与文档、被忽略目录、超出旧扫描预算的无关文件以及可定位的目标；写出路径 glob、大小写、上下文行与返回上限的行为测试，先确认旧工具缺少路径查找且大范围搜索可能遗漏目标。
- [x] 定位并复用受控的 `rg` 运行资源，经 Host 注入可执行路径，以 executable + args 启动，不拼 shell。SDK 资源定位只能在 `packages/runtime-pi` 内完成并导出项目类型，领域代码不 import Pi；若当前 SDK 不提供可分发资源，显式声明生产依赖并接入打包，而非依赖开发机全局 PATH。Windows 独立产物资源路径必须能通过不启动窗口的检查。
- [x] 实现 `find_files` 与增强后的 `search_files`，注册到只读/计划模式白名单及实际工具目录。内容搜索采用结构化输出，取消固定 16 MiB/4000 项作为正常全仓扫描边界；保留 3 秒期限和 64 KiB 可见结果预算，预算到限时保留已有结果并报告不完整。`rg` 退出 1 映射无匹配，退出 2、进程不可用和取消分别映射真实状态；后端缺失不降格为成功空结果。
- [x] 默认尊重 ignore 规则，额外排除 `node_modules`、`.git`、`.mcu-desktop`、`.env*`，不跟随符号链接或 junction。处理 Windows 大小写、路径别名和越界根；后端遍历与返回内容均不得绕过 `workspacePath` 的保护，仅在输出后过滤不算满足边界。受限模式下拒绝或取消不通过 shell 重试绕过。
- [x] 运行 `pnpm exec vitest run packages/agent-host/tests/workspace-search.test.ts packages/agent-host/tests/workspace-find.test.ts packages/agent-host/tests/coding-files.test.ts packages/agent-host/tests/workspace-path.test.ts apps/agent-host/tests/coding-permission-scope.test.ts`。覆盖正则不支持、长行、无结果、部分结果、读取错误、超时、取消、路径保护和可执行资源缺失；若改依赖/打包，另跑 `pnpm verify:boundaries`、`pnpm verify:workspace-deps`、`pnpm build` 并验证产物内资源定位。完成条件是合成大仓库中的已知目标可被找到，失败与不完整状态真实可见。

### 任务 3：可引用且有界的文件读取（HAR-03）

修改 `packages/agent-host/src/coding-tools.ts`，新增 `packages/agent-host/src/workspace-read.ts` 集中处理窗口、编码与预算；修改 `packages/agent-host/tests/coding-files.test.ts`，新增 `workspace-read.test.ts`。本任务沿用已有完整内容查询，不重新建设聊天/轨迹阅读器。

- [x] 先写行为测试：LF/CRLF 的真实行号、末行无换行、空文件、越过 EOF、Unicode、二进制、超长单行，以及大于旧 512 KiB 文件的窄窗口；非法小数/负数/零值拒绝。只读取需要的窗口和判定 EOF 所需的数据，以受限扫描及 AbortSignal 终止工作，不同步全量读取任意大文件。
- [x] 按固定接口返回路径、行号、显示范围和继续位置；保留原始文本与展示格式的职责边界。正文连同行号、路径头和分页提示合计采用 48 KiB 预算，为后续包装留余量，总工具文本不得超过后续 64 KiB 包装上限；多字节字符不能拆坏，超长行需明确标记未完整返回，不把被丢弃内容标成可恢复的完整行。
- [x] 校正不完整与 EOF：知道还有内容才给下一行 offset；遇到不能完整返回的单行时，明确当前限制与可用读取方式，不把“下一行”冒充当前行剩余内容。未知总行数省略；不能为展示总数偷偷读完整个大文件。取消、读取失败和越界拒绝采用原错误路径，不返回看似成功的空文本。
- [x] 回归“读取后多行编辑”：模型使用真实源码片段匹配 `oldText`，行号与包装不进入目标文件；既有 LF/CRLF、多次匹配拒绝、并发修改保护保持。运行 `pnpm exec vitest run packages/agent-host/tests/workspace-read.test.ts packages/agent-host/tests/coding-files.test.ts packages/agent-host/tests/workspace-path.test.ts apps/agent-host/tests/coding-execution.test.ts`。完成条件是窄窗口可引用、可续读且能支持精确编辑，可见截断与 details 一致。

### 任务 4：调查、批量与收口指导（HAR-04；依赖任务 2、3）

修改 `apps/agent-host/src/coding-system-prompt.ts` 与 `apps/agent-host/tests/coding-system-prompt.test.ts`，通过 `coding-context.test.ts`、`coding-loop.test.ts` 检验实际发给 Pi 的提示和工具目录。

- [x] 在现有索引/专项文档与不完整搜索规则上补充：路径未知先 `find_files`，内容未知再 `search_files`；根据状态和原因调整查询；独立的读/搜可在同一步执行，有依赖则等待真实结果；回答前检查关键符号与入口到输出的关系，证据足够后收口。
- [x] 不硬编码 GPIO、`docs/SPEC`、先文档后所有源码、每步 2–4 调用或禁止所有 shell 搜索；专用工具不足时允许已授权命令，并检查工具特有退出语义。不强制调用无关技能，不将单工具步骤本身计为错误。
- [x] 运行 `pnpm exec vitest run apps/agent-host/tests/coding-system-prompt.test.ts apps/agent-host/tests/coding-context.test.ts apps/agent-host/tests/coding-loop.test.ts`。单测只证明提示词和工具到达真实请求，不声称证明模型会遵守；真实调查路径是否改善留给任务 6 的样本验证。

### 任务 5：技能目录与结果包装精简（HAR-05；依赖任务 1、3）

修改 `packages/runtime-pi/src/skills.ts`、`coding-resources.ts`、`untrusted.ts`、`events.ts`；回归 `packages/runtime-pi/tests/coding-resources.test.ts`、`runtime-pi.test.ts` 和 `apps/agent-host/tests/coding-context.test.ts`。

- [x] 先覆盖用户明确指定技能、任务明确匹配与无关任务三个场景，以及同名、刷新、显式调用专用技能和引用相对路径。目录精简优先去除重复结构和不需要发送给模型的绝对路径，保留完整触发条件；不以固定首句 120 字符截断描述。正文仍由 `read_skill` 或 Pi 显式展开按需加载，来源记录能区分目录、正文和引用。
- [x] 将重复结果说明改为简短、准确的来源边界，避免“不能基于任何结果调用工具”一类妨碍正常证据追踪的措辞。保留保留标记消毒、标签闭合防伪和凭据保护；本地仓库内容不升级为系统/用户授权。协调任务 3 的可见预算，后续包装不得再次静默截断。
- [x] 用合成目录和工具结果统计字符/字节节省，仅将其视为格式收益；不从字符数直接推算服务商 tokens 或整体提速。运行 `pnpm exec vitest run packages/runtime-pi/tests/coding-resources.test.ts packages/runtime-pi/tests/runtime-pi.test.ts packages/runtime-pi/tests/host-permissions.test.ts packages/agent-host/tests/coding-files.test.ts apps/agent-host/tests/coding-context.test.ts`。完成条件是目录更紧凑且显式技能仍能加载、相对引用仍正确、数据伪造标记不能获得授权。

### 任务 6：统一口径的离线分析与真实样本比较（HAR-06；依赖任务 1–5）

新增只读 `scripts/analyze-coding-trajectory.ts` 和 `tests/coding-trajectory-analysis.test.ts`，消费任务 1 的元数据；Pi 记录通过 `packages/runtime-pi` 的项目接口归一化，DSH 外部记录作为只读输入处理，不增加运行时 DSH 依赖。脚本不发起模型请求、不启动桌面、不执行历史工具；生产采样通过既有 Host 能力显式启用。

- [x] 支持显式 `--format pi|dsh`、`--input`、可选 `--events` 和 `--output`，输出 JSON；流式、有界解析，解压后输入上限 64 MiB，超过时拒绝而非静默统计部分历史。输入路径由本地操作者提供，报告仅输出运行标识、配置和汇总，不复制问题正文、工具结果、凭据或机器绝对路径；合成夹具留在测试代码内。最小验证命令为 `pnpm exec tsx scripts/analyze-coding-trajectory.ts --format pi --input <本地会话文件> --events <本地事件文件> --output <本地汇总文件>`。分析工具本身已实现，不等于对照实验完成。
- [x] 输出步骤/尝试/工具数量、每工具分布、工具批次密度、可识别的窗口重复读取、结束原因、重试、用量桶和有证据的延迟；区别分段续读与相同窗口重复读取，不能将 API start 到 end 称为纯解码。对照语义事件与 Pi 记录的一致性，缺采样标为未知，不能从消息持久化时间推造首 token。运行 `pnpm exec vitest run tests/coding-trajectory-analysis.test.ts`，覆盖零值、缺失、重试、旧日志、不完整尾行、损坏输入和解压预算；再跑 `pnpm typecheck:scripts`。分析工具本身已实现，不等于对照实验完成。
- [ ] 固定被分析工程版本、问题、provider 实际路由/API、模型、推理/输出参数、权限、资源目录和初始会话状态，分别记录 Harness 基线与候选构建及本地补丁身份；每配置至少 3 次，交错运行任务 1 保留的基线、工具改进、再加提示词、再加上下文精简，避免总是后运行的方案获得缓存优势。记录预热方式和缓存状态，无法控制服务端缓存时明确限制。真实请求只在显式启用时运行，普通单测不联网；不能统一 API 的 DSH 样本单独列为外部参照，不冒充控制组。**分析工具与固定条件清单已实现，但完整交错对照与质量核对尚未完成**：现有 3+3 只读对照样本少、缓存不受控、schema 与结果格式不同；`--compare` 已拒绝不同条件混算，但还没有在同一批固定条件下完成可判质量的基线/候选对照。
- [ ] 对工程解释用例逐项核对版本装配、UI 数据源、核心转换、模板输出、跨模块闭环、真实符号与可核查引用；另用不同目录结构的工程解释任务检查泛化。先判质量是否合格，再报告耗时、工具数、尝试数、输入/缓存与中位数波动，解释错误重试和缓存差异。结果不低于基线质量且中位耗时/调用数改善才记为收益；落在基线波动内只记趋势。真实模型开发的双技术栈 COD-18 仍单独验收，不由这两个解释任务替代。**质量评估未完成**：未见工程的单步固定证据实验只能说明模型在给定材料上的单步回答表现，不能证明原差距主要来自工具循环，也不能证明生产提示词已有泛化收益；下一步应先在未见工程上做完整的调查、修改与验证任务，每次只改变一项提示词或工具行为，只有改善成功率、减少漏证据或无效操作的改动才保留。

### 当前实现状态（2026-11-14）

HAR-01–HAR-06 的代码与本地失败测试、定向回归已落地：Pi 公开请求/响应/首内容回调与工具事件写入语义事件；`find_files` 与增强 `search_files` 使用受控 `rg`，状态区分完整、不完整、不可用、失败和取消；`read_file` 返回真实路径、行号、显示范围与继续位置；提示词补充调查/收口指导；技能目录改为一行式并保留完整触发条件；轨迹分析脚本支持 Pi/DSH 只读汇总。2026-11-14 使用当前 `openai-completions` 路由和同一 GPIO 问题完成 3 次真实候选运行：墙钟 356 / 380 / 484 秒（中位 380 秒），模型尝试 57 / 55 / 60 次，工具调用 82 / 79 / 111 次，答案 9,939 / 13,918 / 12,852 字符；与历史单次基线 424.4 秒、67 次尝试、111 次工具、8,986 字符相比，候选中位耗时约下降 10%，调用数下降约 15%–26%。该对照不是同时刻的三次基线，质量仅完成关键符号与链路覆盖抽查，不等同于完整 rubric 或 HAR-04/06 验收。 新分析器已用确定计数的 Pi/DSH 夹具及本地模拟接口生成的两份真实格式日志验证；两侧均可追踪查找、检索和读取，工具批次密度均按实际有工具的步骤计算。DSH 的用量从消息事件读取，缺少首内容时间时留空。2026-11-14 另以同一固定 GPIO 源码、空会话、Command Go 的 `deepseek/deepseek-v4.1-flash` 和 Chat Completions 做了 DSH headless 与 McuStudio Host 各 3 次交错的只读对照。六份答案均覆盖 UI、预处理和 HAL/LL 主链路，但未完整说明型号代码配置的回退及公共/系列/型号宏表覆盖，完整质量门槛两组均为 0/3。观察到的轮次耗时中位数分别为 261.09 和 336.19 秒，工具调用中位数分别为 72 和 110；每组样本少、服务端缓存不受控制、工具 schema 和结果格式也不同，数字用于定位调查开销。保持当前默认；这次未见压缩或大结果重复读取，继续使用现有有界文件分页。单个工程解释任务不代替 COD-18，也不足以证明通用 Coding 质量持平。Windows 独立产物的 `rg` 复制与 `MCU_RG_PATH` 注入已接入打包脚本，`pnpm desktop:pack:win` 已通过资源检查并确认 `win-unpacked/resources/rg.exe` 存在；尚未运行安装包 E2E。

09′ 补齐了只读分析的固定条件与多轮汇总口径：`scripts/analyze-coding-trajectory.ts` 支持 `--config`（白名单固定条件，`question` 只接受标识符，不复制问题正文、工具结果、凭据或绝对路径）与 `--compare`（多轮 min/median/max，偶数样本取中间两值均值；条件缺失、不一致或排除 `runIndex` 后为空都直接拒绝，汇总结果标注 `conditionsEnforced: true`，并显式输出 `qualityGate: 'not-evaluated'` 表示脚本不判答案质量）。2026-11-14 在**未见工程**（`deepseek-harness` 系统提示分段源码）上，以 `deepseek/deepseek-v4.1-flash` / `openai-completions` / 16384 输出上限、无工具、固定 10,473 字节证据，交错运行当前生产提示（4,959 字节）与最小身份提示（109 字节）各 3 次：按三点 rubric 两臂均 9/9，质量无可分辨差异；wall 中位 41,111 / 28,459 ms，样本少且服务端缓存不受控，不构成提示词成本结论。结合上段 3+3 只读对照（工具调用中位 72 / 110、耗时中位 261.09 / 336.19 秒、完整质量门槛两组均 0/3）与下文 DSH 只读会话的实际提示规模，这些数字**只能用于定位调查开销**，样本少、服务端缓存不受控、工具 schema 与结果格式也不同，不能作因果结论。本轮实验同时更换了工程、预先提供固定证据并禁用工具，两臂质量均 9/9、无可分辨差异，只说明模型在给定材料上的**单步回答表现**；它**不能证明原先的差距主要来自工具循环，也不能证明生产提示词已有泛化收益**。提示词实验在 GPIO 特定机制上的局部收益未在未见工程复现，不能记为通用质量提升。`--compare` 已改为在固定条件不一致或缺失时拒绝汇总，避免不同模型/路由/权限或被手写的样本被合成一组中位数。保持当前默认；本轮是无工具单次回答，不与工具循环合格率或延迟混算，不代替 COD-18，也不作为「质量已接近 DSH」的依据。逐轮研究与复现记录只保留在本地私有目录，不进入仓库或公开清单。

11 的真实模型验收在用户明确授权下用 Command Go `deepseek/deepseek-v4.1-flash` 完成：`pnpm test:cdp` 冒烟 **10/10**、CDP 进阶真实命令审批 **10/10**（批准→真实 `exit 0`、拒绝→不执行）；`dsh-coding-live.spec.ts` 双技术栈 COD-18 **2 通过 / 1 跳过 / 0 失败**（2.0 分钟），TypeScript 与 Python 两个受控工程均由真实失败 `exit 1` 起、模型读源与测试后只改指定的两个文件、独立复测 `exit 0` 且 4/4 测试通过，Git diff 与冻结命令审批记录齐全，全程无代码干预；第三例因当前 `workspace-path.ts` 已修复而按设计自动跳过。凭据只从 `~/.pi/agent/auth.json` 运行时读取，未打印、未写盘、未进仓库。Windows 安装包批次（打包与 `test:e2e:packaged`）按用户叫停未继续，未运行；桌面交互的其余可控 provider 批次未在本轮重跑。以上不证明通用 Coding 质量持平，也不代替 COD-18 的完整双技术栈人工抽检。

### DSH 可复用项复核（2026-11-14）

复核 DSH `39163dd` 的源码、base 配置与上述真实 headless 会话后，仍有值得同步的局部能力。该只读会话实际系统提示只有身份、模型和 read/glob/grep 指导；完整 Web 快照中的写入、后台作业、子智能体和浏览器指导并未进入这组请求。McuStudio 的调查/收口指导已覆盖基础工具选择，不能将 DSH 更少的调用归因于一套尚未移植的质量提示词，也不能把静态快照的每一段复制到当前工具目录。

| 优先级 | 可参考的 DSH 能力 | 当前证据与后续取舍 |
| --- | --- | --- |
| 已修正 | `tool-fs/src/read-render.ts` 在模型可见正文标出实际范围、截断和继续 offset | [有界读取](../../packages/agent-host/src/workspace-read.ts) 的头部、续读 footer 和 details 统一按实际输出行计算，48 KiB 原始预算包含头尾，同时按运行时同一消毒函数计算 64 KiB 内容预算，避免保留标记膨胀触发包装层二次截断；200 行、每行 1000 字节的窗口输出 1–48 行并提示 `offset=49`，此时 `eof=false`，即使扫描已知总数 200。EOF 与空文件明确显示总行数；单行裁剪另有正文标记。目录超出 1000 项时正文显示实际返回/可见总数并指导用 find_files 或子目录收窄。保留 LF/CRLF 连续分页不丢行测试，以及本地 HTTP 接口捕获实际 Chat Completions 消息的回归（包含保留标记扩张场景）；details 不发送给模型，不能单独承担续读指引。 |
| 已补齐 | read/glob/grep 的参数描述、默认值和结果范围说明 | [工具目录](../../packages/agent-host/src/coding-tools.ts) 的 read offset/limit 使用 integer、最小值 1、默认值 1/2000 与行数上限；描述字节与单行裁剪。find/search 说明 glob、正则、路径作用域、默认值和结果上限（包含上下文行），保留实际搜索状态与范围。本项目继续排除凭据和内部目录，不照搬 DSH 的忽略文件策略。 |
| 已接入 | 默认启用的 `repeat-tool-reminder`，同名同参数连续调用达到 3/5/8 次时提醒 | [Pi 扩展](../../packages/runtime-pi/src/repeat-tool-reminder.ts) 仅在 Coding 中启用，按模型声明顺序统计具有结果的调用，包括被拒绝的调用；参数对象递归排序，数组保留顺序，完整规范化 JSON 散列参与比较，不只比较预览。不同调用或真实用户消息（含 steering）重置。提醒在 turn_end 追加为带来源的持久 custom_message，隐藏聊天气泡但进入下一模型请求，保留其他边界条目；不否决调用、不改变权限、续跑或完成判定。区别于 DSH，提醒省略原始参数预览，避免再次复制敏感值。前六个 GPIO 样本没有相同读窗口重复，这项不能承诺消除当前调查开销。 |
| 可选的质量增强 | `fs-observation-policy` 的会话级读版本与写入前新鲜度校验 | 该组件在 DSH base 中 `disabled: true`，不能算成默认对照组优势。临时工作区探针确认本项目允许未读覆盖、读取后覆盖并发修改，以及删除读取后被用户修改的文件；临时文件重命名和精确 oldText 匹配并不提供这一保护。若引入，需覆盖读取/写入/删除/会话恢复及外部命令改动后的失效语义。 |
| 保持证据驱动 | 可选 apply_patch、spill 与日志重建机制 | DSH base 的 applyPatch 同样关闭；既有样本未支持通用 spill 能带来收益。请求期上下文重写的持久重建有诊断价值，但不能直接推导答案质量收益；不因本次复核迁移 DSH Loop 或重写 Pi 会话。 |

此前另外执行 DSH 的 filesystem、observation-policy 和 repeat-tool-reminder 三个测试文件：119 通过、1 跳过、5 失败；五项均在创建文件符号链接时遇到 Windows `EPERM`，未到达待测行为，不能称整组测试通过。临时探针用于复现，修复的保留回归使用真实文件、Pi Loop 和本地可控 HTTP provider，分别检查正文、持久化条目及最终消息序列化；这些检查不作为桌面或真实模型质量验收证据。移植来源见 DSH-029，沿用 MIT 声明。

提示词另做了固定证据实验：使用已授权的 Command Go `deepseek/deepseek-v4.1-flash`、Chat Completions、16384 输出上限，不添加推理参数；GPIO 与权限切换两个问题各使用同一份源码片段、单次回答且不提供工具。保留当前提示词的安全、权限与沟通段，只将调查指导替换为从 DSH 实际会话提取并适配工具名的精简指导，第三版再补通用语义检查：配置选择和默认值、回退与合并的区别、覆盖顺序、转换至输出和执行条件、不能把默认值说成恒定行为。三版交错运行，每版每题各 3 次，共 18 次尝试、16 份有效答案；权限题出现一次 `TimeoutError` 和一次 `TypeError`，未保存 HTTP 状态、根因未确定，不替换失败样本，也不将其归因于提示词。

| 提示词版本 | 系统正文 UTF-8 字节 | 型号优先、系列回退明确准确 | 宏表后者覆盖前者明确准确 | 进一步说明顶层浅合并 |
| --- | --- | --- | --- | --- |
| 当前版 | 3053 | 2/3 | 1/3 | 0/3 |
| DSH 式精简指导 | 2168 | 1/3 | 0/3 | 0/3 |
| 精简指导加通用语义核对 | 2577 | 3/3 | 3/3 | 1/3 |

上表只评价 GPIO 已完整提供的解析器和宏表装配两个机制，不是完整答案合格率；列出文件但未说明优先级不计准确，说明覆盖但未说明浅合并也分别记录。评分先遮蔽条件标签，再由同一研究助手核对语义，不是独立双盲。固定证据包含有意保留的代码缺口，UI 加载器、部分辅助函数与权限刷新消费点没有全部提供，不能把相应不确定性算成模型错误；权限题不据此给出产品安全通过结论。此次三组都直接调用同一个模型接口，不是重新对比三个 Harness，不能与前述真实调查的合格率或延迟混算。语义核对对已知遗漏呈现改善方向，但只涉及一个熟悉的 GPIO 机制。

本次修复后的[生产提示词](../../apps/agent-host/src/coding-system-prompt.ts) 参考 DSH 的读/找/搜指导，明确按可见续读 offset 获取后续窗口；保留本地授权、安全、调查收口、并行独立查询和验证要求，补入通用的配置回退与合并区别、覆盖顺序、浅/深合并和输出/执行条件核对，不嵌入 GPIO 专用答案。实际请求测试覆盖普通、完全权限、只读和计划模式，后两者仍不暴露项目命令指导。这个组合与上表实验版不完全相同，尚未做未见工程或完整 Agent Loop 的提示词 A/B，不能把局部实验收益记为生产质量提升；后续按 HAR-06 验证泛化和调查开销，COD-18 的双技术栈开发仍单独验收。

### 执行、整合与检查

默认按任务 1 → 2 → 3 → 4 → 5 → 6 执行，每项先用失败行为测试确认缺口，再做最小实现、运行对应测试并复核差异；不为新增显示文案写镜像实现的测试。任务 1 与检索/读取逻辑可独立开发，但 `coding-tools.ts` 的注册与白名单由同一整合者顺序修改；任务 5 与任务 1 共用 `events.ts`，等待计时接口稳定后再整合。只有明确委派并行开发时才分配子任务，不因本文自动创建子智能体或工作树。

每项整合后更新对应工程事实与产品验收状态，复核没有把候选方案标为已实现。最终执行 `pnpm lint`、`pnpm typecheck`、受影响的单元测试和 `pnpm build`；前端/vendor 有改动再执行 `pnpm desktop:dsh:build` 与 `pnpm verify:vendor`，依赖/边界变化执行对应门禁。每次文档变更执行 `pnpm verify:docs`，提交前执行 `pnpm verify:secrets` 和 `git diff --check`；已通过且未受后续变更影响的检查不重复。只改本计划时仅需文档门禁与差异检查，不重跑代码测试。桌面 E2E、CDP、真实窗口和安装包 E2E 仍只在用户明确要求时运行，计划本身不构成运行授权。
