# Agent 提示词与 Skill 工作流设计与优化

本目录记录 McuStudio Harness 的系统提示词、Skill 工作流、MCU 知识初始化、硬件视图与知识包相关设计与计划。

## 文档目录

| # | 文档 | 用途 |
|---|---|---|
| 0 | [README.md](README.md) | 索引、范围、阅读顺序 |
| 1 | [2026-11-25-system-prompt-design.md](specs/2026-11-25-system-prompt-design.md) | 语言选择、Claude Code / Codex 做法、书中技巧、当前差距 |
| 2 | [2026-11-25-system-prompt-requirements.md](specs/2026-11-25-system-prompt-requirements.md) | 需求拆分（`SP-01` … `SP-14`）与验收条件 |
| 3 | [2026-11-25-system-prompt-optimization-plan.md](plans/2026-11-25-system-prompt-optimization-plan.md) | P0/P1/P2 计划、文件映射、测试与指标 |
| 4 | [2026-11-25-mcu-knowledge-initialization-design.md](specs/2026-11-25-mcu-knowledge-initialization-design.md) | MCU 工程知识初始化核对设计（讨论稿） |
| 5 | [2026-11-26-embeddedskills-audit-refactor-plan.md](plans/2026-11-26-embeddedskills-audit-refactor-plan.md) | embeddedskills 审计、路由与单 hub 重构计划 |
| 6 | [2026-11-26-embeddedskills-asset-quality-plan.md](plans/2026-11-26-embeddedskills-asset-quality-plan.md) | SKILL 主体、脚本与参考文档的渐进披露和脚本契约优化计划 |
| 7 | [2026-11-26-skills-verification-eval-plan.md](plans/2026-11-26-skills-verification-eval-plan.md) | Skill 合规、触发、执行与真实问题覆盖验证计划 |
| 8 | [2026-11-27-stateful-mcu-eval-experiment-plan.md](plans/2026-11-27-stateful-mcu-eval-experiment-plan.md) | 状态化 MCU 环境与 thin 环境的配对实验 |
| 9 | [2026-11-27-mcu-evidence-and-eval-loop-plan.md](plans/2026-11-27-mcu-evidence-and-eval-loop-plan.md) | USART 会话结果与失败回归（评审稿） |
| 10 | [2026-11-28-path-identity-and-data-root-plan.md](plans/2026-11-28-path-identity-and-data-root-plan.md) | 路径身份、数据根与迁移计划（评审稿） |
| 11 | [2026-11-28-agent-preset-framework-plan.md](plans/2026-11-28-agent-preset-framework-plan.md) | Agent 预设框架与标准/MCU 模式（评审稿） |
| 12 | [2026-11-29-knowledge-skill-cutover-plan.md](plans/2026-11-29-knowledge-skill-cutover-plan.md) | 用户库、工程锁、快照、查询与切换（评审稿） |
| 13 | [2026-11-29-first-version-plan.md](plans/2026-11-29-first-version-plan.md) | 首版只读硬件视图与测试接口（待复核） |
| 14 | [2026-11-30-knowledge-pack-generator-plan.md](plans/2026-11-30-knowledge-pack-generator-plan.md) | 知识库模板、生成器与系列包打包（待审核） |
| 15 | [2026-11-30-clock-tree-view-plan.md](plans/2026-11-30-clock-tree-view-plan.md) | 时钟树整图与 clock 契约计划（T0–T5 完成） |
| 16 | [2026-11-30-peripheral-configuration-plan.md](plans/2026-11-30-peripheral-configuration-plan.md) | 外设配置、SDK 参数与查询（评审稿） |
| 17 | [2026-11-30-project-panel-shared-knowledge-plan.md](plans/2026-11-30-project-panel-shared-knowledge-plan.md) | 项目侧栏与共享知识版本计划 |

## 阅读顺序

1. 先读 [2026-11-25-system-prompt-design.md](specs/2026-11-25-system-prompt-design.md) 理解设计空间，用 [2026-11-25-system-prompt-requirements.md](specs/2026-11-25-system-prompt-requirements.md) 作为评审清单，用 [2026-11-25-system-prompt-optimization-plan.md](plans/2026-11-25-system-prompt-optimization-plan.md) 安排实施。
4. Skill 审计与重构独立阅读 [2026-11-26-embeddedskills-audit-refactor-plan.md](plans/2026-11-26-embeddedskills-audit-refactor-plan.md)。
5. 资产质量阅读 [2026-11-26-embeddedskills-asset-quality-plan.md](plans/2026-11-26-embeddedskills-asset-quality-plan.md)，先定正文、脚本和 reference 契约。
6. 验证方案阅读 [2026-11-26-skills-verification-eval-plan.md](plans/2026-11-26-skills-verification-eval-plan.md)，先审 L0–L4 边界与阈值。
7. 状态化环境实验阅读 [2026-11-27-stateful-mcu-eval-experiment-plan.md](plans/2026-11-27-stateful-mcu-eval-experiment-plan.md)，先验证 thin/stateful 配对。
8. 会话证据和失败回归阅读 [2026-11-27-mcu-evidence-and-eval-loop-plan.md](plans/2026-11-27-mcu-evidence-and-eval-loop-plan.md)，从 USART 的 LED 误报评审首期范围。
9. Agent 预设与模式组合阅读 [2026-11-28-agent-preset-framework-plan.md](plans/2026-11-28-agent-preset-framework-plan.md)，先确认阶段 1 范围。
10. 知识库 Skill 切换阅读 [2026-11-29-knowledge-skill-cutover-plan.md](plans/2026-11-29-knowledge-skill-cutover-plan.md)，先确认用户库、工程锁和会话快照。
11. 首版只读硬件视图阅读 [2026-11-29-first-version-plan.md](plans/2026-11-29-first-version-plan.md)，先确认 DSH React、统一外设、精简时钟、知识包反向验证与用户数据。
13. 时钟树只读整图阅读 [2026-11-30-clock-tree-view-plan.md](plans/2026-11-30-clock-tree-view-plan.md)，先确认 `mcustudio.json.clock` 契约与整图数据来源。


## 范围

- 范围内：系统提示词、Skill 路由、MCU 知识初始化（4）、embeddedskills 审计（5–7）、状态化实验（8）、路径迁移（10）、Agent 预设（11）、知识库 Skill 切换（12）、硬件视图（13）、工程骨架生成（14）、时钟树整图（15）、项目侧栏与共享知识版本（17）。
- 范围外：模型路由、权限引擎实现、工具执行实现、具体视觉稿与像素级 UI 措辞。

## 依据

- McuStudio Harness 实现：`apps/agent-host`、`packages/runtime-pi`。
- 《上下文工程》复习精读：`深入Agent/02-上下文工程-复习精读.md`（私有学习笔记）。
- Claude Code 提示词结构（第三方整理）：[腾讯云解析](https://cloud.tencent.com.cn/developer/article/2701872?policyId=1003)、[labuladong 系统提示词指南](https://labuladong.online/zh/interview/agent/system-prompt/)、[Piebald 提示词归档](https://github.com/piebald-ai/claude-code-system-prompts)。
- Claude Code 动态区块说明：[Claude Agent SDK 文档](https://code.claude.com/docs/zh-CN/agent-sdk/modifying-system-prompts#decide-on-a-starting-point)。
- Codex 基座提示词：[openai/codex base_instructions/default.md](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/prompts/base_instructions/default.md?plain=1)。
- Codex 提示词/AGENTS.md 结构（第三方整理）：[open-docs Codex prompts](https://github.com/bgauryy/open-docs/blob/main/docs/codex_cli/05-system-prompts.md)。

> 公开提示词描述会随版本变化，部分是第三方还原。应作为设计证据，而不是当前版本的官方规范。
