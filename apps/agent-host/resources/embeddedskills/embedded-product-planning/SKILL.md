---
name: embedded-product-planning
description: >-
  Product-stage navigation for ambiguous or multi-stage embedded work: requirements,
  hardware selection, decomposition, wiring/power-up, module development, and integration.
  Use when the user asks what to do next in an embedded project, where to start an embedded
  project, how to sequence an existing multi-stage embedded project, or how to handle unclear
  hardware/pin/silkscreen facts that affect multiple modules. For a known single build, flash,
  debug, or serial task use the matching capability Skill; for a project-specific build/flash/debug
  failure use firmware-workflow. Do not use for general software, web, SaaS, backend/frontend, or mobile
  product work; do not use for single-point tasks.
metadata:
  keywords: "嵌入式产品,样机,研发导航,下一步,下一步做什么,从哪开始,已有工程下一步,产品定义,需求,需求评审,选型,选型确认,拆解,接线,上电,上电顺序,单模块,联调,联调顺序,验收,多模块,多阶段,项目推进,丝印不清,引脚不确定"
---

# Embedded Product Workflow

把“我想做一个设备”或“现有项目下一步做什么”变成可验证的工程动作。本 Skill 只负责判断阶段、选择下一最小目标和交接；具体构建、烧录、调试、串口、总线操作加载对应能力 Skill。

## 何时使用 / 何时不用

使用：请求跨需求、选型、接线、模块开发和联调中的多个环节；现有工程或文档不足以判断下一步；需求、硬件或接线变化会影响多个模块；需要把一次操作的结果放回整个项目，决定下一步。

不用：只写一个驱动或一个模块的局部代码；只编译、只烧录、只调试、只看一个报错；只查芯片引脚、时钟、外设或寄存器事实；已有工程范围清楚、局部修改不改变产品行为。

单点任务直接加载对应能力 Skill；需要构建、烧录、调试编排时用 `firmware-workflow`。

**新建 MCU 工程**：确认完整料号后，使用 `read_skill(name=firmware-workflow, path=references/project-create.md)` 进入建工程流程。

## 先看项目现状

先读代码、文档、工程配置和调试记录，不要重复问用户：目标、使用场景和约束；现有工程结构、构建入口、已实现模块和未完成部分；需求、选型、接线、调试记录和版本；手头板卡、模块、探针、串口、电源和测量工具；已知芯片/模块事实及其来源。

读不到的再问最关键的一两个问题；推断写成假设，不写成事实。

## 选择阶段

| 阶段 | 进入条件 | 读取 |
|---|---|---|
| 需求与拆解 | 想法模糊、范围/验收不清，或需要模块边界、接口和开发顺序 | [需求设计](references/requirements.md)，跨模块时再读 [功能拆解](references/decomposition.md) |
| 硬件选型 | 功能需要落到具体器件和接口 | [硬件选型](references/selection.md) |
| 接线与上电 | 已定硬件，需要电源树、连接表、电气检查和分步上电 | [接线与上电](references/wiring.md) |
| 单模块开发 | 某个模块可以独立开发和验证 | [单模块开发](references/module-development.md) |
| 功能联调 | 多个模块需要一起完成真实场景 | [系统联调](references/integration.md) |
| 案例 | 需要看从需求到联调的完整推进方式 | [温控风扇案例](references/case-study-fan.md) |

已有项目不要从头重问：先判断需求是否仍有效、选型和接线是否确定、哪些模块只有代码没有实测、当前阻塞是知识/硬件/工具/接线/代码，再进入对应阶段补齐产物。

## 选择下一最小目标

依次问：这轮要改变什么（新增/修改行为、迁移、排障、构建，还是只查事实）；现有证据缺哪一层（需求、硬件事实、接线、代码、构建结果，还是实板观察）；最小可验证目标是什么，需要哪种证据才能停（主机测试、构建、烧录、实板观察、系统场景，还是资料）。

不是每轮都要烧录：纯逻辑可停在主机测试，构建任务可停在构建结果，只有需要板上行为时才烧录观察。首次用某块板、换探针/接线，或无法判断代码/接线/工具问题时，再做最小链路验证。

## 证据与安全

- 不伪造引脚、电压、电流、寄存器值、器件参数、价格、库存、串口日志或测量结果；查不到写“未知”并说明需要什么资料或测量。
- 编译通过只说明构建成功；烧录成功只说明写入成功；功能是否通过必须有实际观察。用户说“接好了”“烧好了”只代表动作完成。
- 上电、改变供电、短接、长时间运行电机/加热器件、高压或大电流操作前，先说明风险和预期现象，并遵循宿主确认机制。
- 故障排查一次只改一个变量，保留可回退的版本或记录；先查电源和共地，再查接线/配置，最后怀疑代码。
- 不替用户做功能取舍；给出候选、代价和影响，由用户决定。不把密码、Token、密钥写进项目文档、日志或提交记录。
- 不为了走流程而走流程；小项目可以合并产物。

## 项目知识库

项目知识库 Skill 由宿主按工程锁从用户级内容库注入，`skill_id` 使用 `kb-<domain>-<vendor>-<subject>`。进入项目时：

1. 用 `skill_search` 或会话提供的 Skill 目录发现 `kb-*`，不要扫描 `.agent` 或用户库目录。
2. 按当前会话快照和工程目标匹配：MCU 使用会话料号/封装，其他领域读 `knowledgeTargets[]`；优先精确器件，其次系列/模块，最后领域通用。
3. 用 `read_skill` 加载匹配 Skill 的 `SKILL.md`，记录 `skill_id@version`；后续事实通过 `knowledge_query` 和该 Skill 的请求契约获取，需要核对手册或 SDK 原文时用当前会话的 `knowledge://` 路径配合 `find_files`、`search_files` 与 `read_file`，不直接读包内 JSON，也不替换成别的版本。
4. 多领域分别加载；同一领域多个同优先级候选时列给用户选择。
5. 没有匹配 Skill 时说明建议安装的 `skill_id` 和缺失领域。`knowledge_query` 不可用时从工程资料、原理图、源码和实测取证，仍无法确认就写“未知”，不得用经验补器件事实。

## 执行入口

| 任务 | 使用 |
|---|---|
| 跨工具构建/烧录/调试规划 | `firmware-workflow` |
| 编译 | `keil`、`gcc`、`iar`、`makefile`、`eide`、`platformio`、`esp-idf` |
| 烧录/调试 | `pyocd`、`openocd`、`jlink`、`probe-rs` 及对应构建 Skill |
| 串口/CAN/Modbus/网络/逻辑分析仪 | `serial`、`can-bus`、`modbus`、`network-debug`、`logic-analyzer` |
| 代码/内存/RTOS 分析 | `static-analysis`、`memory-analysis`、`rtos-debug` |

按工程入口直接选 Skill：`.ewp` → `iar`，`.uvprojx` → `keil`，CMake → `gcc`，Makefile/PlatformIO/ESP-IDF/EIDE 同理。Target/Configuration 不确定时先让对应 Skill 枚举和消歧。不要凭经验猜命令、参数或串口。

## 输出与停止

- 单次操作：会话内给结论、证据和产物位置，不新建文档。
- 需要续做的小项目：一页 `项目笔记.md`，记录目标、已确认事实及来源、本轮决定、验证结果和下一步。
- 多人维护/长期迭代：需求与设计记录稳定；验证记录按次追加；原理图、引脚表、日志用链接关联，不重复抄写。
- 交付时分列：编译结果、烧录结果、实际观察、未验证。不要用“应该可以”“理论上没问题”代替该场景需要的证据。

模板在 `assets/`，按需使用，不要求全部创建；已有文档直接引用，只补缺失信息。

## References

- [需求设计](references/requirements.md)
- [硬件选型](references/selection.md)
- [功能拆解](references/decomposition.md)
- [接线与上电](references/wiring.md)
- [单模块开发](references/module-development.md)
- [系统联调](references/integration.md)
- [温控风扇案例](references/case-study-fan.md)
- [第三方来源](references/THIRD_PARTY_NOTICES.md)
