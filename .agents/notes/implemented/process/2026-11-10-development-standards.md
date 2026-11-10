# Agent Note: Development standards adoption

Status: implemented

## Problem

代码尚未开始，需要先建立一套 Agent 可执行、可机械检查、能随代码生长的开发规范，避免规则只停留在文档里。

## Decision

采用 DSH 验证过的制度形态：根 `AGENTS.md` + `docs/` + `.agents/skills/` + `.agents/notes/` + `.github/` + `scripts/` 门禁。第一版采用「完整骨架 + 最小内容」，分 P0-a / P0-b 两阶段；每个阶段结束交 WorkBuddy 审核。

## Alternatives considered

- **一次性复制 DSH 全量规则**：规则多、维护面大，新项目无法验证。
- **规范工具化优先**：在 S0 前投入过多基础设施，收益不足。
- **只写 AGENTS.md 不建 docs/notes**：无法承载架构、决策与工作流。

## Consequences

- P0 有明确阶段门禁与审核停点；P1/P2 再按代码生长补文档与 gate。
- 规则必须同时有 home、检查方式、owner 与负向证据。
