---
name: mcu-project-workflow
description: MCU 工程外设配置和时钟分析的入口。先确认工程目标与固定知识版本，再进入适用的专项流程。
---

# MCU 工程工作流

1. 判断用户是在查事实、评估配置，还是分析时钟。需要区分相近请求时，阅读 [任务分流](references/task-routing.md)。
2. 如果项目已安装 `.agent/` 下的 `kb-*` 知识库 Skill，先用 `read_skill` 按名称加载它，并按该 Skill 的查询入口取事实；没有匹配的项目 Skill 时再调用 `mcu_knowledge`，参数为 `{"operation":"context","source":"project"}`。后续查证复用回执 `data` 中的 `context_ref` 和 `instance_ref`。无工程时按用户选择的包和具体料号解析。目标有歧义时，只确认会改变任务结论的缺口。
3. 在同一主会话用 `read_skill` 按名称加载适用流程。外设能力、引脚与配置评估走 `mcu-peripheral-config`，直接的复杂时钟问题走 `mcu-clock-tree`。相同任务可复用仍有效的 `context_ref`。
4. 汇报实际器件及封装、包版本、结论和证据或缺口。工具或技能不可用时说明障碍。工具返回 `context_stale` 时重新核对目标和配置意图，再发起查询。
