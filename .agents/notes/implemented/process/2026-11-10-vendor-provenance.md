# Agent Note: Vendor provenance ledger

Status: implemented

## Problem

从 DSH / Pi 借鉴或移植代码、样式与构建脚本时，只记录 commit 不足以复现版本，也不足以证明许可与维护责任。

## Decision

每次移植必须登记：源仓库、commit、工作区状态、源/目标路径、修改摘要、许可、维护人、验证项。P0-a 以 `vendor-provenance.md` 为人类台账；P0-b 起 `vendor-provenance.json` 为机器源，Markdown 的 §3 条目区块由脚本渲染，§1/§2/§4/§5 人工维护。

## Alternatives considered

- **只记 DSH commit**：无法复现未提交修改与具体文件映射。
- **只维护 Markdown**：无法被 gate 稳定解析，容易漏字段。
- **只维护 JSON**：人读体验差，规则与待办无处安放。

## Consequences

- 移植可追溯、可校验；无维护人或许可的条目不进入 `ported`。
- `verify:vendor` 只解析 JSON，不解析 Markdown 表格；`render --check` 只比对 §3。
