---
name: mcu-code-review
description: Use when reviewing a mcustudio-harness pull request or commit — checks the diff against AGENTS.md, architecture, security, testing, and the project's L0/verifier rules.
---

# Reviewing a mcustudio-harness Change

## 何时使用

评审 PR、提交或阶段交付物时使用。先读需求与架构，再读 diff；不要凭记忆判断规则。

## 输入

- 变更范围与 diff（`git diff <base>...HEAD` 或 PR diff）
- 根 `AGENTS.md`
- `docs/architecture.md`、`docs/security.md`、`docs/testing.md`
- `vendor-provenance.json` / `vendor-provenance.md`（涉及移植时）
- 相关 `.agents/notes/` 与 `docs/subsystems/`（如存在）

## 步骤

1. 确认 base/head 与工作区干净；检查 diff 是否只包含声明范围内的变化。
2. 读改动路径对应的权威文档；把「规则来源」映射到 diff。
3. 按以下阻断项审查：
   - L0：`SuccessContract` / Verifier / 状态机 / RegressionSet 是否被改动；是否有负向测试。
   - 边界：`packages/domain` 是否 import Pi；只有 `runtime-pi` 可以依赖 Pi；是否出现 `@deepseek-ai/*`。
   - 真源：是否复制 Pi 消息数组 / 把 Pi 会话当审计证据。
   - 事件：13 类语义事件、`events.jsonl` append-only、`context.compacted` 引用规则。
   - 安全：`propose_*` / `apply_*` / `exec_command` 审批路径；审批后 mutate；沙箱降级标注。
   - vendor：移植条目的 `sourceRepo` / `sourceCommit` / `sourcePath` / `targetPath` / `kind` / 许可 / 维护人 / 验证项是否完整；`planned → ported` 是否补齐字段。
   - 测试：测试验证外部世界而非自我报告；负向用例；适当 Mock。
   - 文档：受影响 docs/JSDoc/skill/note 是否同 PR 更新。
4. 区分阻断项与建议项；忽略已经由绿色 gate 覆盖的格式问题。
5. 输出：问题、位置、影响、证据；没有阻断项时明确说「可进入下一阶段」。

## 检查清单

- [ ] 需求/架构/安全/测试文档已读
- [ ] 边界与真源规则未被破坏
- [ ] L0 变更有负向证据
- [ ] 文档与代码同 PR 更新
- [ ] 没有 private 文件、密钥或构建产物进入提交

## 输出 / 证据

阻断项 / 建议项清单；每条附文件、行号、复现或证据链接。

## 参考

- `AGENTS.md`
- `docs/architecture.md`
- `docs/security.md`
- `docs/testing.md`
