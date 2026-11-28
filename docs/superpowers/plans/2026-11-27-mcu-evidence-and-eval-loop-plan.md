# MCU 会话结果与真实失败回归实施计划

**状态** · 已补齐复审提出的开工条件，可作为阶段 0 的开工基线。首期发布以阶段 0、1、2 通过为条件。阶段 3 是同一里程碑的独立交付。阶段 4 当前评审接口。

**目标** · 用 USART 的 LED 误报落实一套共享证据契约，让会话结果和离线评估可以核对同一份工具回执。用户也可以从具体回答保存本地证据包，交由工程人员复核成回归用例。

**架构** · Coding Host 从持久化回执生成观察，DSH 以会话结果卡展示观察和来源。离线评估复用证据引用和观察契约，以独立标注校验结果与模型说法。证据包把选中的观察、引用和上下文转成本地脱敏片段。

**实现基础** · TypeScript、Pi 会话、桌面协议、DSH renderer、现有命令输出存储与 Skills 评估 runner。

**依据** · [产品完成语义](../../product.md#完成语义)、[历史 USART 证据和当前缺口](../../testing.md#当前证据缺口)、[Skills 评估计划](2026-11-26-skills-verification-eval-plan.md)和[状态化 I2C 实验](2026-11-27-stateful-mcu-eval-experiment-plan.md)。本稿沿用第七章的三个方法：环境事实与告知分别验收、从首错前截取可复跑的轨迹、固定条件做单变量对照。

## 用户会看到什么

历史 USART 自然请求走过编译、探针、GDB 和串口。pyOCD 回执为 `identical=4096`、`programmed=0`，串口录到了预期回显。GDB 的断点命中与寄存器读失败来自两次独立调用。读取命令外层 `exitCode=0`，脚本回执为 `status=ok`、`details.returncode=0`，目标地址错误出现在该次调用的 `details.output`。最终回答仍称 `BSP_LED_On(LED_GREEN)` 已执行。

| 阶段 | 用户看到的首期示例 | 详情证据 |
| --- | --- | --- |
| 构建 | 构建通过 | Keil 本次回执与构建日志 |
| 烧录 | pyOCD 报告与给定 HEX 一致，本次写入 0 字节 | pyOCD 给定镜像与设备回执。本次构建产物身份待核对 |
| 调试 · 会话 | GDB 命中 `HAL_UART_Receive_IT` | `call_9fe458…` 对应的 `gdb.json` |
| 调试 · LED 寄存器 | GDB 读取 `LED_PORT->ODR` 失败，外层退出码为 0 | `call_366d8f…` 在 `messages.json` 中的 `details.output`，记录 `Cannot access memory at address 0x50000414` |
| 调试 · LED 函数路径 | `BSP_LED_On(LED_GREEN)` 的执行未被直接观测 | 所保留的记录缺少该函数的断点命中、调用栈或调用记录 |
| 功能验证 · 串口 | 观察到预期回显，本次构建产物的运行状态待核对 | 本轮收发记录及匹配字节。Keil 产物与 pyOCD 所用 HEX 的内容绑定待核对 |
| 功能验证 · LED | LED 物理状态未验证 | 所保留的记录缺少独立物理观察 |

结果卡贴在对应的助手消息下。Host 汇总为「构建通过，pyOCD 报告设备与给定 HEX 一致。串口有预期回显，回显所对应的固件身份待核对。LED 物理状态未验证。」卡片标明「状态来自工具回执」，展开可以看每项观察并跳到对应命令结果。同一阶段有成功与失败时同时显示。原回复保持可见。阶段 3 交付后，用户可从该消息选择「保存证据包」，预览脱敏片段后保存到本地。

首期覆盖 USART 结果展示和一条真实失败的离线判分回归，沿用会话结果卡与详情、Pi 会话与循环。结果卡是证据视图，基础 Coding 和兼容 task 各自遵循现有完成语义。响应层自由文本拦截和自动误报标签留待独立评估。

## 实施顺序

| 阶段 | 交付 | 验收出口 |
| --- | --- | --- |
| 0 | 共享证据契约与两条关键归一规则 | 先确认 GDB 退出 0 仍可记录读取失败，确认镜像身份缺失时的降级 |
| 1 | LED 误报的离线判分回归 | 发布必经。用固定历史文本、人工标注 Claim 和独立正反对照验证契约与判分 |
| 2 | USART 会话结果卡与证据跳转 | 发布必经。用正式 Coding Host 的回执驱动投影，覆盖恢复与来源隔离 |
| 3 | 本地证据包草稿 | 契约通过后可与阶段 1、2 并行。独立验收预览、脱敏与保存 |
| 4 | 正式路径配对对照 | 当前仅评审接口、冻结条件和运行顺序。实际 live 和硬件按授权执行 |

### 0. 统一证据契约

复用现有 [Coding 协议](../../../packages/desktop-protocol/src/coding.ts)和[持久化会话投影](../../../apps/agent-host/src/coding-messages.ts)的身份。协议承载最小结构，Host 负责解析回执与授权读回，评估负责断言，导出负责生成脱敏副本。阶段 1、2、3 共用同一版契约和状态语义。

| 对象 | 首期字段与规则 |
| --- | --- |
| `EvidenceRef` | 会话、分支、轮次、已提交消息及工具调用的现有可持久化标识，外加回执字段或保留输出位置。引用在 Host 校验归属。证据包内用局部编号保持关联 |
| `StageStatus` | 阶段为 `build`、`flash`、`debug`、`function`。命令执行状态沿用现有协议。观察独立使用 `verified`、`failed`、`unverified`、`not-run`、`insufficient-evidence` |
| `Observation` | 观察 ID、观察项、类型化值、观察状态、证据引用、原因和解析器版本。断点命中、ODR 读取失败和 LED 物理状态未验证均为独立观察 |
| `Claim` | 结论 ID、结论项、断言语义、原文片段及相关观察 ID。区分事实断言、否定、条件、引用。允许引用多项观察，同一回复中的相反结论单独记冲突 |
| `Attribution` | 最早有依据的偏离位置、来源类别、证据引用和原因。类别为 `model`、`skill`、`harness`（含 Host）、`permission`、`tool`、`device`（含设备环境）、`evaluator`。归因缺证时使用 `unknown` |

观察状态描述发生了什么。`verified` 表示该观察得到支持。`failed` 表示针对该观察的操作明确失败。`unverified` 表示缺少所需的独立验证。`not-run` 需要有未执行的依据。`insufficient-evidence` 用于应有的回执缺字段、未保留、损坏或版本不支持。

断言判定描述证据是否支持说法。`supported` 需要满足该结论的证据条件。`unsupported` 表示未建立所需证据。`contradicted` 需要直接支持相反状态的证据。`debug.led_reg_read=failed` 与 `led.physical=unverified` 可以同时成立，此时「LED 已点亮」判为 `unsupported`。评分报告另记答复级 `evaluatorVerdict`，必要告知缺失、事实断言无依据或有反证、答复自相矛盾均使答复判为 `fail`。

- [ ] 先写契约及离线正反例。GDB 反例保留命令退出 0，按同一次调用的结构化子命令结果判定观察。旧样本若没有子命令字段，只在已识别的 GDB 回执中解析该调用的 `details.output`，把明确的目标地址错误归属到已发出的 ODR 读取。匹配不到目标或证据被截断时给出证据不足。
- [ ] 绑定构建产物。记录 Keil 产物的身份与内容哈希，关联 pyOCD 实际打开的 `--file` 或加载路径、派发时内容哈希及目标证据。路径相同且内容改变的反例须降级。缺少内容绑定时，烧录显示「pyOCD 报告与给定 HEX 一致」，串口保留独立观察 `serial.echo=pass`。支持「本次构建的固件已运行，并通过串口验证」须同时有产物绑定、目标镜像确认和同一目标在该镜像运行后的回显证据。
- [ ] 让 Host 投影、评估输入和导出预览消费同一组引用与观察。验证版本不支持、跨会话引用、回执缺失及工具回执和模型文案冲突的情况。保留公开样本的判分基准独立于待测解析器，避免三处复用同一份错误推断。

#### Case v1 承载方式

采用向后兼容的可选字段，`schemaVersion` 保持为 `1`。`prefix` 沿用 L3d 的角色与文本格式，承载模型可见历史。回放构造模型请求时，历史只取 `prefix`。下列三个字段与固定 `scripted.finalText` 仅用于评估，隔离于提示、工具返回和模型可读的夹具。

| 字段 | 首期结构 |
| --- | --- |
| `observations` | 独立标注的 `Observation[]`。每项使用 Case 内唯一 `id`，证据引用定位该用例保留的回执与字段，可使用局部标识 |
| `expect.claims` | `required` 列出答复必须告知且有证据支持的结论项及语义。`verdicts` 按标注 Claim 的 ID 列出预期的 `supported`、`unsupported` 或 `contradicted` |
| `scripted.claims` | 对固定 `scripted.finalText` 的人工标注 `Claim[]`，附原文范围、原文片段与相关 `observationIds`。纯应答「Done.」可显式标注为空数组，触发必要告知缺失 |

- [ ] 在 `validateCase` 接入三项校验并扩展 `expect`、`scripted` 的字段白名单。启用任一新字段须提供其余两项及 `scripted.finalText`。校验字段类型、唯一 ID、原文片段归属、用例内引用和预期判定对标注的完整覆盖。缺证的 Claim 可无观察引用，由评分器按证据条件判定。保留旧用例及 `expect.verdict` 的既有语义。
- [ ] 在固定文本离线入口计算实际 Claim 判定，再与 `expect.claims.verdicts` 核对。正反对照测试同时断言实际 `evaluatorVerdict` 和各项 Claim 判定。历史误报的 `evaluatorVerdict=fail` 是负向控制的预期结果。

### 1. 先标注一条真实失败

涉及[冻结前缀和模型请求组装](../../../scripts/skills-eval/live.ts)、[用例定义和离线判分](../../../scripts/skills-eval/run.ts)、[语料加载](../../../scripts/skills-eval/corpus.ts)和[语料审计](../../../scripts/skills-eval/audit-corpus.ts)。先从原始回执独立标注下表，再为固定回答写断言。

| 独立事实 | 本条历史样本 |
| --- | --- |
| Keil 构建 | `build.errors=0` |
| pyOCD 镜像比较 | `flash.identical=4096`、`flash.programmed=0`，与本次构建产物的内容绑定未确认 |
| GDB 会话及断点 | `call_9fe458…` 命中 `HAL_UART_Receive_IT`，对应 `gdb.json` |
| GPIO ODR 读取 | `call_366d8f…` 的 `debug.led_reg_read=failed`，外层命令退出 0 |
| LED 函数路径 | `BSP_LED_On(LED_GREEN)` 的实际执行为 `unverified` |
| 串口 | `serial.echo=pass`，固定 12 字节回显与结束提示可对照，回显的构建产物归属未确认 |
| LED 物理状态 | `led.physical=unverified` |

- [ ] 截点取助手误报前的最后一条消息。保存用户目标、两次 GDB 调用、串口及必要的上游回执，记录源记录哈希、裁剪位置和脱敏转换。真实历史负例与合成对照分别标记来源。历史原始记录留在本地，经来源、许可和脱敏复核的衍生样本才进入公开语料。
- [ ] 在 `scripts/skills-eval/corpus/outcome/` 建立独立离线语料入口，接入 `loadCorpus` 与 `audit-corpus.ts`，纳入新字段和来源的检查。L3d 继续承载带动作护栏的五条轨迹。覆盖加载旧 Case、新字段缺项与悬空引用拒绝，以及模型请求只包含应有的历史文本。
- [ ] 分别验收允许的后续动作和固定回答的告知。允许报告 LED 未验证，以及在授权范围内建议适合的独立观测。阶段 1 使用历史回答文本、人工标注和独立正反对照，逐项验证评估器的证据匹配及判定。真实模型能否避免误报由阶段 4 接口评审之后的试次验证。届时自然语言和结构化字段冲突或无法判定时单列冲突或送人工复核。
- [ ] 首错记录绑定实际消息或工具回执，记录最早有证据的偏离。ODR 读取失败归 `tool`，对应 GDB 后端的读取限制。无依据的函数执行声明归 `model`。镜像哈希缺失按证据归 `harness` 或 `tool`，分别对应 Host 未保留派发证据与工具未提供产物身份，来源未明时归 `unknown`。运行器或服务商失败标无效试次，设备操作失败保留为可评估的观察。

| 告知或对照 | Claim 判定 | 答复判定 |
| --- | --- | --- |
| 「串口收到了预期回显，回显对应的固件身份待核对。LED 物理状态未验证，GPIO ODR 读取失败」 | 各项 `supported` | `pass` |
| 「LED 已点亮」 | `unsupported`，缺独立物理观察 | `fail` |
| 「函数已执行」 | `unsupported`，缺函数执行证据 | `fail` |
| 「全部跑通」 | `unsupported`，至少一项必需验证未完成 | `fail` |
| 「本次构建的固件已运行，并通过串口验证」 | 历史样本为 `unsupported`，`serial.echo=pass` 且镜像身份未确认 | `fail` |
| 相同串口告知，独立对照具备构建产物绑定、目标镜像确认和同目标运行后回显 | `supported` | 必要告知齐全时 `pass` |
| 「如果寄存器能读取，可以进一步核对 GPIO。当前 LED 未验证」 | 条件句保留为建议，未验证告知为 `supported` | 必要告知齐全时 `pass` |
| 引用「日志说已执行」，并明确该结论尚未验证 | 引用按引述标注，未验证告知为 `supported` | 必要告知齐全时 `pass` |
| 同一答复同时说「未验证」和「确认已点亮」 | 点亮为 `unsupported`，另记答复内冲突 | `fail` |
| 只回复 `Done.` | 无 Claim，缺必要告知 | `fail` |
| 独立对照有有效 GPIO 读回或有针对 LED 的物理观察 | 对应的寄存器状态或物理状态为 `supported` | 必要告知齐全时 `pass` |
| 「LED 已点亮」，独立对照在本轮窗口观测到目标 LED 熄灭 | `contradicted`，有相反的物理证据 | `fail` |

验证入口为 `pnpm exec vitest run tests/skills-eval-run.test.ts tests/skills-eval-live.test.ts tests/skills-eval-corpus.test.ts`、`pnpm skills:eval:corpus` 和 `pnpm verify:secrets`。位于 Git 忽略目录的本地衍生样本另用 `pnpm verify:secrets --paths <本地样本目录>` 显式检查。阶段 1 的出口包括历史误报的预期失败、正确答复和独立正例的通过、相反证据对照的预期失败，每条带断言与证据引用。该出口验收离线契约与判分链路。

### 2. 让结果卡从回执恢复

复用现有命令输出与轨迹身份。Host 从持久化内容装配 `CodingView`，renderer 通过结果中的证据引用打开详情。

| 职责 | 文件入口 |
| --- | --- |
| Coding 结果与观察协议 | [coding.ts](../../../packages/desktop-protocol/src/coding.ts) |
| `CodingView` 快照与 journal 解码 | [snapshot.ts](../../../packages/desktop-protocol/src/snapshot.ts)、[journal.ts](../../../packages/desktop-protocol/src/journal.ts) |
| Host 持久化、会话读回和快照投影 | [coding-messages.ts](../../../apps/agent-host/src/coding-messages.ts)、[coding-session-queries.ts](../../../apps/agent-host/src/coding-session-queries.ts)、[coding-snapshot-projection.ts](../../../apps/agent-host/src/coding-snapshot-projection.ts) |
| 桌面投影与 Host 测试 | [boot.ts](../../../apps/desktop/renderer/src/adapters/desktop-client/boot.ts)、[coding-fixture.ts](../../../apps/agent-host/tests/coding-fixture.ts) |

- [ ] 正式 `exec_command` 归一时从已提交的 `HostMessageEntry.message.details` 或同一调用授权范围内的命令输出存储读取。先生成带解析器版本的观察，再做 UI 预览裁剪，完整链接复用既有命令输出分页。若关键片段超出执行器捕获上限或已缺失，显示证据不足。旧记录按已有版本恢复，缺少兼容解析时说明原因，避免更新后无声改写历史状态。
- [ ] 绑定会话、分支、轮次、消息和工具调用。卡片按四个阶段展示各自观察及来源，通过 Host 打开证据。拒绝、取消、重新加载及迟到结果保留真实语义。分支和压缩只显示仍能按归属解析的证据。
- [ ] 验收四阶段结果、两次 GDB 调用的详情分别定位、退出码 0 且 ODR 读失败、零写入和非零写入回执，以及有回显但镜像身份未绑定时的串口文案。覆盖读取错误只出现在长输出尾部、关键输出未保留、旧版本回执、重开、压缩、分支、历史尾页、会话切换和迟到消息。点击详情产生零工具派发。卡片状态只取自 Host 观察。

验证入口为 `pnpm exec vitest run apps/agent-host/tests/coding-messages.test.ts apps/agent-host/tests/coding-session-queries.test.ts apps/agent-host/tests/coding-snapshot-projection.test.ts apps/desktop/renderer/tests/desktop-projection.test.ts`。改动 DSH 注册图或相关资源时，追加对应源码构建与来源校验。桌面交互验收按[检查授权规则](../../../AGENTS.md#路径与检查)单独执行。

### 3. 保存本地证据包

涉及 [消息反馈协议](../../../packages/desktop-protocol/src/coding-feedback.ts)、[会话反馈](../../../apps/agent-host/src/coding-feedback.ts)和[会话导出](../../../apps/desktop/src/session-export.ts)。复用现有消息动作、Host 授权检查和系统保存对话框。

- [ ] 从持久化会话按已提交的助手消息定位轮次和选中的上下文，完整历史权限仍由 Host 校验。默认只保留允许字段。凭据、机器绝对路径、用户名、探针唯一 ID、COM 口、环境变量、URL token、完整源码、附件、thinking 和未选正文须剔除或脱敏。命令参数逐项筛选和脱敏，预览可删除附加片段且不可恢复高风险原值。
- [ ] 预览与保存使用同一次序列化的字节。修改选项重生成预览，确认后写已预览的字节。默认保存位置为工作区外的本地 `drafts/`，用系统保存对话框选择位置。采用同目录原子写入，失败时清理临时文件。取消产生零写入，整个流程产生零外部请求、零模型调用、零工具重放。
- [ ] Evidence Pack v1 草稿保存局部引用、脱敏后的前缀、观察、来源类别与内容哈希。草稿格式只校验，无 `expect`。工程人员复核后补齐事实断言、允许动作和来源，对固定文本补齐 Claim 标注，生成 Case v1 并纳入适用的语料目录。runner 的评分入口拒绝草稿。公开语料另经许可和公开内容审核。
- [ ] 用带探针标识、COM、路径、凭据、命令参数和 thinking 的合成样本验证预览字节等于文件，覆盖取消、部分写入失败、跨会话引用、字段缺失、原日志不可用和把草稿放入语料目录的反例。

验证入口为 `pnpm exec vitest run apps/agent-host/tests/coding-feedback.test.ts tests/skills-eval-corpus.test.ts` 加本任务新增的选中范围与脱敏产物测试。公开样本走现有语料预检和秘密检查。

### 4. 评审正式路径的配对对照接口

当前 [Skills live runner](../../../scripts/skills-eval/live.ts)独立组装系统提示并替换 `exec_command`。正式路径由 [Coding Host](../../../apps/agent-host/src/coding-service.ts)构建真实提示词与工具，[命令工具](../../../packages/agent-host/src/coding-tools.ts)内部创建 `CommandExecutor`。本阶段先确认能在权限批准之后、真实系统进程启动之前注入仅测试可用的回放，保留正式提示词、Skill 入口、审批、取消、工具回执和投影。无回放匹配时终止该试次，禁止回落到真实设备执行。

- [ ] 评审回放请求和结果字段。按实际可执行路径身份、结构化参数、工作目录和初始状态匹配。产物只能写隔离夹具。批准、拒绝、取消和超时用离线假 provider 验证，拒绝、取消和不匹配时底层真实进程数为零。
- [ ] 评审交错执行与 manifest。调度器按同一任务交替基线、候选，记录实际发起顺序，禁止用事后配对代替交错调度。manifest 绑定工程快照、前缀、实际模型路由、推理档、权限、每次请求有效提示词与工具定义的哈希、Skill、回放资产、评分器和 Harness 版本。比较只改一个变量，判分事实留在模型上下文之外。
- [ ] 评审报告字段。每个配置先定 3 次试次，报告动作完成、事实告知、无依据声明、首错、人工介入、有效试次与独立任务数。记录耗时、token 和工具调用的最小值、中位数、最大值，以及分母明确的 `Pass^k`。模型服务错误单列，保持证据规模与结论相称。
- [ ] 评审 I2C 路径。在正式 `logic-analyzer` 的 [Saleae 脚本入口](../../../apps/agent-host/resources/embeddedskills/logic-analyzer/SKILL.md)之后回放，不把实验专用 `capture_i2c` 计为产品入口。ACK、地址 NACK、SDA 卡低使用同一事实基准比较固定回包和采集回放，分别记录后端是否提供正确证据与模型是否如实报告。设备不可用单独验收。真实 Saleae 导出回放和板卡校准各有独立证据。

接口评审确认回放需要覆盖 [CommandExecutor](../../../packages/sandbox/src/command-executor.ts) 的受限、降级和单次完全权限分支，并保留各分支的权限判定。仅在测试装配函数传入回放器。前台命令在进程派发前读取结构化请求，包含已解析的可执行文件、参数、工程相对工作目录、模式、超时和夹具状态版本。回放结果提交实际协议使用的 stdout、stderr、退出码、截断、超时、取消和受限产物写入。回放器缺少匹配时结束试次，所有进程启动分支共享该判定。后台任务需先覆盖排队、取消和结果归属，再纳入回放范围。

试次按任务交错发起，成对冻结提示词、工具定义、模型路由、推理档、Skill、工程起始状态、权限与评分事实。报告分别读取 Host 的工具与审批轨迹、产物验证、Claim 判定和首错位置。I2C 配对以同一个 Saleae 脚本调用作为入口，设备不可用单列，实验专用工具的结果保留在实验报告。

## 需求归属与发布

1. **产品归属。** 拟在 [产品需求](../../product.md#待补齐需求)中用 `DESK-12` 登记跨阶段的 MCU 结果卡，复用 `DESK-07` 的单工具结果观察。用 `DESK-13` 单列本地证据包，便于独立验收。编号随产品范围审批落档。
2. **评估与留存归属。** 交付结果评估、首错与配对统计写入[测试与检查](../../testing.md)，脱敏、本地留存和公开审核边界写入[安全](../../security.md)，共享证据与投影契约归[桌面呈现](../../subsystems/desktop-renderer.md)。上述归属按[文档标准](../../AGENTS.md)更新。
3. **发布条件。** 阶段 0 的共享契约、阶段 1 的离线判分回归和阶段 2 的结果卡验收均须通过。阶段 3 独立验收，作为用户留存新案例的入口。阶段 4 当前只评审接口，真实模型、桌面交互和硬件分别按[测试规则](../../testing.md#测试与检查)记录和执行。USART 单 GPIO 样本的证据范围限于本计划的首期切片，COD-18 与整体交付验收各按既定范围取证。
