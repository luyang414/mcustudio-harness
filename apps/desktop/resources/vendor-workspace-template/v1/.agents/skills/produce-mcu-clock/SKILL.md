---
name: produce-mcu-clock
description: 当用户要从原厂时钟图、RCC 寄存器和 SDK 制作或补齐整个 MCU 系列的时钟树、外设时钟与门控、RCC 指南和查询时使用。
---

# 制作 MCU 系列时钟知识

从厂商仓根开始。读目标系列的料号登记、资料登记、覆盖基准和已验证发行包的时钟契约。把时钟作为系列基础任务，一次处理全部时钟域和消费实例。复用同一套发布格式、时钟求值器和查询入口。节点、实例和查询的字段见[时钟发布契约](references/clock-contract.md)。

1. **登记独立基准。** 先从原厂图、寄存器字段表、器件头和适用型号表分别列出节点、输入边、每个有效档位及编码、消费者、门控和适用料号。包含振荡源、PLL、系统与总线、独立分支、固定频率、限制及派生规则。记录关闭或保留编码和原件定位。请维护者在厂商仓对照原件审阅并记录基准摘要。源图和寄存器或 SDK 有分歧时，将差异与适用条件写入问题清单。
2. **生成时钟树。** 在系列目录保存可重跑的厂商解析入口和资料版本。产出 references/knowledge/clock.json，使用 mcu-clock-tree/1 的 nodes、选档、上游引用和 consumerPaths。工程选值使用 mcu-clock-config/1。沿用原厂字段、实例名和时钟信号。晶振频率和工程配置按实际输入记录，缺失时保留未知。用寄存器表补齐图上省略的选择条件，用 SDK 交叉核对。记录门控停钟、时钟源运行条件和无法表达的规则。
3. **关联实例。** 在每个适用料号的 devices/<料号>/ips.json 中登记实例 RCC 来源、使能寄存器和位，有证据时登记 HAL 宏。区分总线访问门控、独立工作时钟、共享门控和复用模式。按实际变体与封装核对适用性，避免把候选路由或共用头文件位定义直接当作实例存在的证据。
4. **同步文档和查询。** 同时输出 references/knowledge/ips/_shared/RCC.md 及 references/query-contract.md，从发布 Skill 链接它们。RCC.md 说明来源、拓扑、时钟配置、门控、派生规则、型号差异和未覆盖项。用包内 query.cjs 实测 rcc。includeFrequency: false 用于查结构和门控，clock.values 用于按配置求频。测试常用总线路径、计时器或 ADC 等派生规则、至少一条独立分支、缺输入和不适用实例。
5. **校验并复核。** 在厂商仓根运行下面的命令，将路径替换成实际产物。脚本检查节点 ID 与类型后缀、DIV/MUL 数值、上游引用和循环、消费路径方向。带 `--config` 时，另查工程配置的节点和选值。修复报错后，再按原件基准逐项对账节点、边、档位、实例和门控，并运行漏边、漏档位、漏实例的负向检查。用 Viewer 核对完整模型、原件和各料号的消费与门控，记录差异和批次指纹。维护者确认候选后按厂商仓发布流程打包。

   ```sh
   node tools/vendor-knowledge/validate-clock.mjs --clock "path/to/clock.json"
   node tools/vendor-knowledge/validate-clock.mjs --clock "path/to/clock.json" --config "path/to/clock-config.json"
   ```
