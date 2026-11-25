# System Prompt Design & Optimization

This folder documents how the McuStudio Harness coding-agent system prompt is designed, what Claude Code and Codex do, which techniques apply from *Context Engineering*, and how we should split and implement the changes.

The primary documents are in English. A Chinese translation is kept beside each English file for comparison and study only; if they diverge, the English file is authoritative.

## Documents

| # | English | Chinese (study copy) | Purpose |
|---|---|---|---|
| 0 | [README.md](README.md) | [README.zh-CN.md](README.zh-CN.md) | Index, scope, reading order |
| 1 | [2026-11-25-system-prompt-design.md](specs/2026-11-25-system-prompt-design.md) | [2026-11-25-system-prompt-design.zh-CN.md](specs/2026-11-25-system-prompt-design.zh-CN.md) | Language choice, Claude Code / Codex practices, book techniques, current gaps |
| 2 | [2026-11-25-system-prompt-requirements.md](specs/2026-11-25-system-prompt-requirements.md) | [2026-11-25-system-prompt-requirements.zh-CN.md](specs/2026-11-25-system-prompt-requirements.zh-CN.md) | Requirement breakdown (`SP-01` … `SP-14`) and acceptance criteria |
| 3 | [2026-11-25-system-prompt-optimization-plan.md](plans/2026-11-25-system-prompt-optimization-plan.md) | [2026-11-25-system-prompt-optimization-plan.zh-CN.md](plans/2026-11-25-system-prompt-optimization-plan.zh-CN.md) | P0/P1/P2 plan, file mapping, tests, metrics |

## Reading order

1. Start with [2026-11-25-system-prompt-design.md](specs/2026-11-25-system-prompt-design.md) to understand the design space.
2. Use [2026-11-25-system-prompt-requirements.md](specs/2026-11-25-system-prompt-requirements.md) as the review checklist.
3. Use [2026-11-25-system-prompt-optimization-plan.md](plans/2026-11-25-system-prompt-optimization-plan.md) to schedule changes.

## Scope

- In scope: system prompt content and structure, tool descriptions, dynamic context placement, prompt-cache invariants, skill routing descriptions, prompt evaluation.
- Out of scope: model routing, permission-engine implementation, tool execution implementation, product copy, and user-facing UI wording.

## Sources

- McuStudio Harness implementation: `apps/agent-host/src/coding-system-prompt.ts`, `packages/agent-host/src/coding-tools.ts`, `apps/agent-host/src/coding-service.ts`, `packages/runtime-pi/src/session.ts`.
- *Context Engineering* study notes: `深入Agent/02-上下文工程-复习精读.md` (private study notes).
- Claude Code prompt structure (third-party summaries): [Tencent Cloud analysis](https://cloud.tencent.com.cn/developer/article/2701872?policyId=1003), [labuladong system-prompt guide](https://labuladong.online/zh/interview/agent/system-prompt/), [Piebald prompt archive](https://github.com/piebald-ai/claude-code-system-prompts).
- Claude Code dynamic-section guidance: [Claude Agent SDK docs](https://code.claude.com/docs/zh-CN/agent-sdk/modifying-system-prompts#decide-on-a-starting-point).
- Codex base instructions: [openai/codex base_instructions/default.md](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/prompts/base_instructions/default.md?plain=1).
- Codex prompt/AGENTS.md structure (third-party summary): [open-docs Codex prompts](https://github.com/bgauryy/open-docs/blob/main/docs/codex_cli/05-system-prompts.md).

> Public prompt descriptions are version-sensitive and partly third-party reconstructions. Treat them as design evidence, not as official specifications for the current release.
