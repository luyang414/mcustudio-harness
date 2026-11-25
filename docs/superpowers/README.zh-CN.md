# 系统提示词设计与优化

本目录记录 McuStudio Harness coding agent 系统提示词的设计依据、Claude Code / Codex 的做法、《上下文工程》中可用的技巧，以及我们应如何拆分需求并落地。

主文档使用英文。每个英文文档旁边保留中文翻译，**仅用于对照学习**；若两者不一致，以英文文件为准。

## 文档目录

| # | 英文 | 中文（对照学习） | 用途 |
|---|---|---|---|
| 0 | [README.md](README.md) | [README.zh-CN.md](README.zh-CN.md) | 索引、范围、阅读顺序 |
| 1 | [2026-11-25-system-prompt-design.md](specs/2026-11-25-system-prompt-design.md) | [2026-11-25-system-prompt-design.zh-CN.md](specs/2026-11-25-system-prompt-design.zh-CN.md) | 语言选择、Claude Code / Codex 做法、书中技巧、当前差距 |
| 2 | [2026-11-25-system-prompt-requirements.md](specs/2026-11-25-system-prompt-requirements.md) | [2026-11-25-system-prompt-requirements.zh-CN.md](specs/2026-11-25-system-prompt-requirements.zh-CN.md) | 需求拆分（`SP-01` … `SP-14`）与验收条件 |
| 3 | [2026-11-25-system-prompt-optimization-plan.md](plans/2026-11-25-system-prompt-optimization-plan.md) | [2026-11-25-system-prompt-optimization-plan.zh-CN.md](plans/2026-11-25-system-prompt-optimization-plan.zh-CN.md) | P0/P1/P2 计划、文件映射、测试与指标 |

## 阅读顺序

1. 先读 [2026-11-25-system-prompt-design.md](specs/2026-11-25-system-prompt-design.md)，理解设计空间。
2. 用 [2026-11-25-system-prompt-requirements.md](specs/2026-11-25-system-prompt-requirements.md) 作为评审清单。
3. 用 [2026-11-25-system-prompt-optimization-plan.md](plans/2026-11-25-system-prompt-optimization-plan.md) 安排实施。

## 范围

- 范围内：system prompt 内容与结构、工具描述、动态上下文位置、prompt cache 不变量、Skill 路由描述、提示词评估。
- 范围外：模型路由、权限引擎实现、工具执行实现、产品文案、用户界面措辞。

## 依据

- McuStudio Harness 实现：`apps/agent-host/src/coding-system-prompt.ts`、`packages/agent-host/src/coding-tools.ts`、`apps/agent-host/src/coding-service.ts`、`packages/runtime-pi/src/session.ts`。
- 《上下文工程》复习精读：`深入Agent/02-上下文工程-复习精读.md`（私有学习笔记）。
- Claude Code 提示词结构（第三方整理）：[腾讯云解析](https://cloud.tencent.com.cn/developer/article/2701872?policyId=1003)、[labuladong 系统提示词指南](https://labuladong.online/zh/interview/agent/system-prompt/)、[Piebald 提示词归档](https://github.com/piebald-ai/claude-code-system-prompts)。
- Claude Code 动态区块说明：[Claude Agent SDK 文档](https://code.claude.com/docs/zh-CN/agent-sdk/modifying-system-prompts#decide-on-a-starting-point)。
- Codex 基座提示词：[openai/codex base_instructions/default.md](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/prompts/base_instructions/default.md?plain=1)。
- Codex 提示词/AGENTS.md 结构（第三方整理）：[open-docs Codex prompts](https://github.com/bgauryy/open-docs/blob/main/docs/codex_cli/05-system-prompts.md)。

> 公开提示词描述会随版本变化，部分是第三方还原。应作为设计证据，而不是当前版本的官方规范。
