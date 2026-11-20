---
name: mcu-peripheral-config
description: 跨厂商核对 MCU 外设能力、引脚复用、GPIO、资源占用、参数组合和 SDK 映射。
---

# 外设配置

1. 从当前任务接续有效的 `context_ref`。首次查询时用 `context` 解析当前工程，或按用户明确选择的包与料号解析目录目标。
2. 用 `mcu_knowledge` 的 `facts` 按需查询 `capabilities`、`pins`、`resources`、`clocks`。遇到复用或 GPIO 问题，读 [引脚复用与 GPIO](references/pinmux-and-gpio.md)。涉及共享资源和占用，读 [资源冲突](references/resource-conflicts.md)。
3. 组装类型化的配置提议。选择适用的 Profile 和范围，细节见 [配置模型](references/configuration-model.md)。遇到时钟路径歧义、跨域或多级分频时，按 [时钟依赖](references/clock-dependencies.md) 加载 `mcu-clock-tree`。
4. 用 `assess` 获取检查项和推导。按 [判定回执](references/assessment-results.md) 解释已有结论和缺口。需要展开出处时，用 `evidence` 回查工具给出的引用。
