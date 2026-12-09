# 选择并裁剪外设参数参考

在[外设版本目录](catalog.md)找同类外设。每类保留一到三个有代表性的配置版本。[来源索引](index.json)记录版本、原模板、摘要与复核清单的位置。版本号用于标识参考模型，保留目标厂商的实例名、字段名、信号名和 SDK 符号。

1. 读目标系列已验收的基础包以及手册、SDK。在版本指南中比较工作模式、参数选项、范围、信号和依赖；参考版本可按实例选择。没有合适参考时，沿用[参数格式](../../.agents/skills/produce-mcu-peripheral/references/parameter-format.md)直接从目标资料建模。
2. 阅读所选版本的 `parameters.json` 和可能附带的 `review.json`。在系列的解析或构建入口记录选用版本、该保留的模式和参数、应移除的选项以及需要新增或补证的规则。模板初值、复位值和例程选值分别核对。证据未覆盖的条件登记到系列覆盖缺口。
3. 在系列产物的 `ips/<IP>/parameters.json` 写入裁剪后的 profile。在目标实例记录中绑定 profile；只有少量参数差异时使用 `parameterOverrides` 和 `removedParameters`。_GPIO_、NVIC、DMA 和时钟沿用目标系列与封装的实际资源。
4. 从厂商仓根运行 `node tools/vendor-knowledge/validate-peripheral.mjs --catalog "<系列候选知识目录>/ips/<IP>/parameters.json"`。再用候选包内查询检查目标配置、被裁掉的模式或选项、边界及实例资源。按[外设专项 Skill](../../.agents/skills/produce-mcu-peripheral/SKILL.md)记录结果并打包。

把此目录作为建模输入。知识包构建读取系列自己的数据与证据，发布其覆盖范围内实际核对的配置。
