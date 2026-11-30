# Agent 提示词与 Skill 工作流设计与优化

本目录记录 McuStudio Harness 系统提示词与 Skill 工作流的设计依据和落地计划；同时收录 MCU 工程知识初始化核对、embeddedskills 审计与资产质量、路径身份与数据根迁移、Agent 预设、知识库 Skill 用户级内容库与同版切换，以及首版只读硬件视图与测试环境落地计划。

主文档使用**中文**写作。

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
| 9 | [2026-11-27-mcu-evidence-and-eval-loop-plan.md](plans/2026-11-27-mcu-evidence-and-eval-loop-plan.md) | USART 会话结果与真实失败回归实施计划（评审稿） |
| 10 | [2026-11-28-path-identity-and-data-root-plan.md](plans/2026-11-28-path-identity-and-data-root-plan.md) | 路径身份、数据根与迁移分阶段计划（评审稿） |
| 11 | [2026-11-28-agent-preset-framework-plan.md](plans/2026-11-28-agent-preset-framework-plan.md) | 会话级 Agent 预设框架、标准模式与 MCU 开发模式实施计划（评审稿） |
| 12 | [2026-11-29-knowledge-skill-cutover-plan.md](plans/2026-11-29-knowledge-skill-cutover-plan.md) | 用户级内容库、工程锁、会话快照、查询取证与同版切换实施计划（评审稿） |
| 13 | [2026-11-29-first-version-plan.md](plans/2026-11-29-first-version-plan.md) | 首版 DSH React 只读硬件视图与测试环境接口验证计划（评审稿） |
| 14 | [时钟树计划](plans/2026-11-30-clock-tree-view-plan.md) | 只读时钟树 |

## 阅读顺序

1. 先读 [2026-11-25-system-prompt-design.md](specs/2026-11-25-system-prompt-design.md)，理解设计空间。
2. 用 [2026-11-25-system-prompt-requirements.md](specs/2026-11-25-system-prompt-requirements.md) 作为评审清单。
3. 用 [2026-11-25-system-prompt-optimization-plan.md](plans/2026-11-25-system-prompt-optimization-plan.md) 安排实施。
4. Skill 审计与重构独立阅读 [2026-11-26-embeddedskills-audit-refactor-plan.md](plans/2026-11-26-embeddedskills-audit-refactor-plan.md)，不并入系统提示词实施顺序。
5. 资产质量阅读 [2026-11-26-embeddedskills-asset-quality-plan.md](plans/2026-11-26-embeddedskills-asset-quality-plan.md)，先定正文、脚本和 reference 契约，再进入行为评估。
6. 验证方案阅读 [2026-11-26-skills-verification-eval-plan.md](plans/2026-11-26-skills-verification-eval-plan.md)，先审 L0–L4 边界、真实语料覆盖、配对基线和阈值。
7. 状态化环境实验阅读 [2026-11-27-stateful-mcu-eval-experiment-plan.md](plans/2026-11-27-stateful-mcu-eval-experiment-plan.md)，先验证 thin/stateful 配对，不直接改现有 L3b。
8. 会话证据和失败回归阅读 [2026-11-27-mcu-evidence-and-eval-loop-plan.md](plans/2026-11-27-mcu-evidence-and-eval-loop-plan.md)，从 USART 的 LED 误报评审首期范围。
9. Agent 预设与模式组合阅读 [2026-11-28-agent-preset-framework-plan.md](plans/2026-11-28-agent-preset-framework-plan.md)，先确认阶段 1 只交付标准模式与 MCU 开发模式。
10. 知识库 Skill 切换阅读 [2026-11-29-knowledge-skill-cutover-plan.md](plans/2026-11-29-knowledge-skill-cutover-plan.md)，先确认用户级内容库、工程锁、会话快照和同版移除旧链。
11. 首版只读硬件视图阅读 [2026-11-29-first-version-plan.md](plans/2026-11-29-first-version-plan.md)，先确认 DSH React、统一外设、精简时钟、知识包反向验证与用户数据。

## 范围

- 范围内：system prompt 内容与结构、工具描述、动态上下文位置、prompt cache 不变量、Skill 路由描述、提示词评估；MCU 工程知识初始化核对（第 4 篇）；embeddedskills 审计、路由、单 hub 结构与兼容（第 5 篇）；SKILL 主体、脚本与 reference 的资产质量（第 6 篇）；Skill 合规、触发、执行与真实问题覆盖验证（第 7 篇）；状态化环境与 thin 环境配对实验（第 8 篇）；路径身份与数据根迁移（第 10 篇）；会话级 Agent 预设、标准模式与 MCU 开发模式（第 11 篇）；知识库 Skill 用户级内容库、工程锁、查询取证与同版切换（第 12 篇）；首版只读硬件视图与测试环境落地（第 13 篇）。
- 范围外：模型路由、权限引擎实现、工具执行实现、具体视觉稿与像素级 UI 措辞。

## 依据

- McuStudio Harness 实现：`apps/agent-host/src/coding-system-prompt.ts`、`packages/agent-host/src/coding-tools.ts`、`apps/agent-host/src/coding-service.ts`、`packages/runtime-pi/src/session.ts`。
- 《上下文工程》复习精读：`深入Agent/02-上下文工程-复习精读.md`（私有学习笔记）。
- Claude Code 提示词结构（第三方整理）：[腾讯云解析](https://cloud.tencent.com.cn/developer/article/2701872?policyId=1003)、[labuladong 系统提示词指南](https://labuladong.online/zh/interview/agent/system-prompt/)、[Piebald 提示词归档](https://github.com/piebald-ai/claude-code-system-prompts)。
- Claude Code 动态区块说明：[Claude Agent SDK 文档](https://code.claude.com/docs/zh-CN/agent-sdk/modifying-system-prompts#decide-on-a-starting-point)。
- Codex 基座提示词：[openai/codex base_instructions/default.md](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/prompts/base_instructions/default.md?plain=1)。
- Codex 提示词/AGENTS.md 结构（第三方整理）：[open-docs Codex prompts](https://github.com/bgauryy/open-docs/blob/main/docs/codex_cli/05-system-prompts.md)。

> 公开提示词描述会随版本变化，部分是第三方还原。应作为设计证据，而不是当前版本的官方规范。
