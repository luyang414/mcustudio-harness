# 工程设计与实施计划

本目录记录 McuStudio Harness 的工作流设计、功能计划和工程重构计划。

## 文档目录

| # | 文档 | 用途 |
|---|---|---|
| 1 | [2026-11-25-system-prompt-design.md](specs/2026-11-25-system-prompt-design.md) | 语言选择、Claude Code / Codex 做法、书中技巧、当前差距 |
| 2 | [2026-11-25-system-prompt-requirements.md](specs/2026-11-25-system-prompt-requirements.md) | 需求拆分（`SP-01` … `SP-14`）与验收条件 |
| 3 | [2026-11-25-system-prompt-optimization-plan.md](plans/2026-11-25-system-prompt-optimization-plan.md) | P0/P1/P2 计划、文件映射、测试与指标 |
| 4 | [2026-11-25-mcu-knowledge-initialization-design.md](specs/2026-11-25-mcu-knowledge-initialization-design.md) | MCU 知识初始化设计 |
| 5 | [2026-11-26-embeddedskills-audit-refactor-plan.md](plans/2026-11-26-embeddedskills-audit-refactor-plan.md) | embeddedskills 审计与单 hub 重构 |
| 6 | [2026-11-26-embeddedskills-asset-quality-plan.md](plans/2026-11-26-embeddedskills-asset-quality-plan.md) | SKILL 主体与脚本契约优化计划 |
| 7 | [2026-11-26-skills-verification-eval-plan.md](plans/2026-11-26-skills-verification-eval-plan.md) | Skill 合规、触发与执行验证计划 |
| 8 | [2026-11-27-stateful-mcu-eval-experiment-plan.md](plans/2026-11-27-stateful-mcu-eval-experiment-plan.md) | 状态化与 thin 环境配对实验 |
| 9 | [2026-11-28-path-identity-and-data-root-plan.md](plans/2026-11-28-path-identity-and-data-root-plan.md) | 路径身份、数据根与迁移计划 |
| 10 | [2026-11-28-agent-preset-framework-plan.md](plans/2026-11-28-agent-preset-framework-plan.md) | Agent 预设框架与标准/MCU 模式 |
| 11 | [2026-11-29-knowledge-skill-cutover-plan.md](plans/2026-11-29-knowledge-skill-cutover-plan.md) | 用户库、工程锁、查询与切换的早期计划，版本选择规则已更新 |
| 12 | [2026-11-29-first-version-plan.md](plans/2026-11-29-first-version-plan.md) | 首版只读硬件视图与测试接口，版本选择规则已更新 |
| 13 | [2026-11-30-knowledge-pack-generator-plan.md](plans/2026-11-30-knowledge-pack-generator-plan.md) | 知识库模板、生成器与系列包打包 |
| 14 | [2026-11-30-clock-tree-view-plan.md](plans/2026-11-30-clock-tree-view-plan.md) | 时钟树整图与 clock 契约计划（T0–T5 完成） |
| 15 | [2026-11-30-peripheral-configuration-plan.md](plans/2026-11-30-peripheral-configuration-plan.md) | 外设配置、SDK 参数与查询 |
| 16 | [2026-11-30-project-panel-shared-knowledge-plan.md](plans/2026-11-30-project-panel-shared-knowledge-plan.md) | 项目侧栏与共享知识版本计划 |
| 17 | [2026-11-30-vendor-project-and-knowledge-library-plan.md](plans/2026-11-30-vendor-project-and-knowledge-library-plan.md) | 知识库管理与新建工程 |
| 18 | [2026-12-03-skill-project-instructions-plan.md](plans/2026-12-03-skill-project-instructions-plan.md) | 模板引用、工程规则加载与 Skill 分层 |
| 19 | [2026-12-03-doc-code-consistency-plan.md](plans/2026-12-03-doc-code-consistency-plan.md) | 工作区文件监听、审批契约、工具发现与文档清理 |
| 20 | [2026-12-04-module-boundaries-refactor-plan.md](plans/2026-12-04-module-boundaries-refactor-plan.md) | 依赖门禁、工作区文件、会话生命周期和 DSH 集成拆分 |
| 21 | [厂商模式首版计划](plans/2026-12-06-vendor-example-generation-plan.md) | 系列知识包制作、MCU 模式验收及后续例程验证 |
| 22 | [厂商模式知识包制作技术设计](specs/2026-12-06-vendor-knowledge-production-design.md) | 厂商解析脚本、制作流程、交接契约与 F040E 试点 |
| 23 | [厂商仓计划](plans/2026-12-07-vendor-workspace-bootstrap-plan.md) | 模板与 F040E 验收 |

## 阅读顺序

1. 系统提示词依次阅读[设计](specs/2026-11-25-system-prompt-design.md)、[需求与验收](specs/2026-11-25-system-prompt-requirements.md)和[实施计划](plans/2026-11-25-system-prompt-optimization-plan.md)。
2. 审计与资产质量按目录第 5、6 项阅读。
3. 验证方案阅读 [2026-11-26-skills-verification-eval-plan.md](plans/2026-11-26-skills-verification-eval-plan.md)，先审 L0–L4 边界与阈值。
4. 状态化环境实验阅读 [2026-11-27-stateful-mcu-eval-experiment-plan.md](plans/2026-11-27-stateful-mcu-eval-experiment-plan.md)，先验证 thin/stateful 配对。
5. Agent 预设与模式组合阅读 [2026-11-28-agent-preset-framework-plan.md](plans/2026-11-28-agent-preset-framework-plan.md)，先确认阶段 1 范围。
6. 知识库版本选择以[工程锁与轮次版本](../subsystems/knowledge-skills.md#工程锁与轮次版本)为准。第 11、12 项保留当时的计划和验证记录。
7. 首版只读硬件视图阅读 [2026-11-29-first-version-plan.md](plans/2026-11-29-first-version-plan.md)，先确认 DSH React、外设、时钟与知识包验证。
8. 时钟树整图阅读 [2026-11-30-clock-tree-view-plan.md](plans/2026-11-30-clock-tree-view-plan.md)，先确认 `mcustudio.json.clock` 契约与数据来源。

## 范围

- 范围内：系统提示词、Skill 路由、MCU 知识初始化（4）、embeddedskills（5–7）、状态化实验（8）、路径迁移（9）、Agent 预设（10）、知识库切换（11）、硬件视图（12）、工程骨架（13）、时钟树（14）、项目侧栏（16）、厂商模板（17）、工程模块边界（20）。
- 范围外：模型路由、权限引擎实现、工具执行实现、具体视觉稿与像素级 UI 措辞。

## 依据

- McuStudio Harness 实现：`apps/agent-host`、`packages/runtime-pi`。
- 《上下文工程》复习精读：`深入Agent/02-上下文工程-复习精读.md`（私有学习笔记）。
- Claude Code 提示词结构（第三方整理）：[腾讯云解析](https://cloud.tencent.com.cn/developer/article/2701872?policyId=1003)、[labuladong 系统提示词指南](https://labuladong.online/zh/interview/agent/system-prompt/)、[Piebald 提示词归档](https://github.com/piebald-ai/claude-code-system-prompts)。
- Claude Code 动态区块说明：[Claude Agent SDK 文档](https://code.claude.com/docs/zh-CN/agent-sdk/modifying-system-prompts#decide-on-a-starting-point)。
- Codex 基座提示词：[openai/codex base_instructions/default.md](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/prompts/base_instructions/default.md?plain=1)。
- Codex 提示词/AGENTS.md 结构（第三方整理）：[open-docs Codex prompts](https://github.com/bgauryy/open-docs/blob/main/docs/codex_cli/05-system-prompts.md)。

> 公开提示词描述会随版本变化，部分是第三方还原。应作为设计证据，而不是当前版本的官方规范。
