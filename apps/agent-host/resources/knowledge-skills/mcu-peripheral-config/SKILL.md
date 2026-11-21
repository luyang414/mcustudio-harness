---
name: mcu-peripheral-config
description: 回答 MCU 工程外设怎么配置、能否移植，以及 GPIO 复用、DMA 通道和中断占用问题。
---

# 外设配置

使用工程已绑定版本中适用于当前料号、封装和 SDK 的 `source_checked` 事实直接回答，引用回执中的证据。`candidate` 只列为候选，缺口保持未知。工程源码用于核对本工程实际选值。只有用户要求原文、已核对事实缺少必要依据，或源码与包存在冲突时，才按需打开原文。工程输入缺失时，指出需要补什么即可。

## 先判断用户要什么

- **能否移植或照搬**。先查会改变结论的约束。例如通道已被用户声明占用、目标板时钟未定时，先查 `facts/resources` 的 `dma_assignment` 和 `facts/clocks`，两项均带 `include_evidence: true`。得到 `dma_channel_conflict` 和 `clock_path_incomplete` 后，直接给出不能原样移植的结论、目标板需补齐的时钟与资源输入、以及现有证据定位。此时无需查旧工程的 BRR、SDK 算法或其它通道的详细配置。替代通道等新工程占用确认后再核对。若顺带提及例程引脚，只说明源码选值和新板仍需核对接线。判断某条复用是否为候选时，读取该条路由的 `review_status`，分区的 `gap_refs` 也可能来自其它路由。
- **当前工程怎么配**。先用一次按符号的项目搜索定位实例初始化、GPIO 复用、DMA 通道和 IRQ 入口，再读取命中的代码。用 `facts/pins`、`facts/clocks` 与指定通道的 `facts/resources` 核对代码里的选值和出处。用户问的是怎么配时，可以用一张表写清「引脚、时钟、DMA、IRQ」及其依据。时钟回执缺路径时，写清门控和待核对的时钟源、分频即可。`HSI_VALUE` 只能说明源码默认值。代码与事实已覆盖这四项时，直接给出配置清单和出处，省略 HAL 函数内部实现和其它复用候选。

不同 DMA 通道可能共用 IRQ 向量。换通道时分别核对通道占用和 IRQ 归属。共用向量时，确认 ISR 能处理所有相关通道的中断标志和句柄。例程源码支持说明配置意图，板上通信结果需有实测证据。

## 查询步骤

1. 首次查询工程用 `mcu_knowledge` 的 `{"operation":"context","source":"project"}`。`facts` 和 `assess` 原样使用回执中的 `context_ref` 和 `instance_ref`。复用仍有效的上下文。如果绑定实例与问题不符，说明覆盖缺口。
2. 按问题查询 `pins`、`resources`、`clocks` 或 `capabilities`。用户要求资料依据时，各 `facts` 请求带 `include_evidence: true`。按 `evidence_ref` 对应的事实，直接引用 `evidence_locations` 的资料标题、版本和定位。
3. 核对指定 DMA 通道时，在 `facts/resources` 传 `dma_assignment: {"direction":"rx","channel":"DMA1_Channel2"}`，通道和方向按当前问题填写。用户明确说该通道已被占用时加 `"declared_occupied":true`。按回执的 `occupancy_source` 说明占用依据。需要核对波特率时查 `facts/clocks`，缺有效时钟输入就保留缺口。
4. 用户要求评估完整提议且已具备相应输入时，先读 [配置模型](references/configuration-model.md)，包括必填的 `gpio`，再调用 `assess`。用 [判定回执](references/assessment-results.md) 解释已有结论。指定 DMA 通道的可用性以资源检查为准。
5. 用简短清单交付当前配置或迁移前置条件。对照问题列出的每一项，把结论归到工程源码、知识包事实或待补工程输入。清单齐备后直接作答。`clock_path_incomplete` 时写出已知门控和缺的时钟源或分频。`resource_coverage_missing` 时请用户核对工程占用。用户已声明通道被占用时，直接说明不能照搬该通道，并列出换通道时要同步核对的 IRQ。其它通道的可用性取决于新工程的占用表。手册和芯片复位默认值无法补齐新板的实际时钟或资源占用。
6. 某项事实已有 `source_checked` 出处定位时，引用该定位即可。缺定位时，用 `mcu_knowledge.evidence` 传同一 `context_ref` 和对应的 `evidence_ref`。需要阅读原文时，用 `mcu_reference` 的 `list` 取得资料目录 ID，`search` 传该 ID 和精确章节名或 SDK 符号，`open` 传命中的完整 `ref`。
