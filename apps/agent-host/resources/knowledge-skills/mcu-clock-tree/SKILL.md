---
name: mcu-clock-tree
description: 分析 MCU 时钟源、时钟域、多级选择与分频、外设工作时钟或时钟路径缺口。
---

# 时钟树分析

1. 使用当前任务有效的 `context_ref` 和 `instance_ref`。直接加载本技能时先读 `mcu-project-workflow`。调用 `mcu_knowledge` 的 `facts` 查询 `clocks` 时，从同一 `context` 回执的 `data` 原样取两个标识。
2. 按 [时钟拓扑](references/clock-topology.md) 追踪目标节点，并分别记录工作时钟、所需门控和各自证据。
3. 用工具结果核对频率与所选路径。遇到分频或频率变化，读 [频率推导](references/frequency-derivation.md)。输入条件不足时，按 [分析用例](references/clock-analysis-cases.md) 定位缺口。
4. 把路径、已确认频率及未知节点交回当前任务。需要展开原件时使用工具回执中的证据引用。
