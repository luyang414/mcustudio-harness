---
name: mcu-pr-description
description: Use when creating or updating a mcustudio-harness pull request description — defines Motivation, Changes, Testing, Checklist, and AI Usage sections.
---

# Writing PR Descriptions

## 何时使用

创建 PR 或 PR 描述已与代码不一致时使用。

## 输入

- Issue 编号（同仓库）
- `git diff <base>...HEAD`
- 实际运行过的命令与输出
- AI 参与阶段与人工决策点

## 步骤

1. **Motivation**：一句话说明问题；使用 `Fixes #N` 或 `Refs #N` 引用同仓库 Issue。
2. **Changes**：分别写 Interface changes 与 Behavior changes；没有写 `None`。
3. **Testing**：先写测试设计（行为矩阵/性能前后/文档检查），再列测试条目；只列实际跑过的命令与结果；证据放 `<details><summary>Proof</summary>`。
4. **Checklist**：依赖边界、文档同 PR、vendor 台账、负向测试、密钥与脱敏。
5. **AI Usage**：按阶段（breakdown / design / testing / implementation / review）记录 AI 级别与人工决策点；无 AI 参与写 None。
6. 写完后回读：五个 section 齐全，没有过期内容。

## 检查清单

- [ ] 引用了同仓库 Issue
- [ ] Testing 只列实际跑过的命令
- [ ] 负向证据可复跑
- [ ] AI Usage 与真实过程一致

## 输出 / 证据

PR 描述正文（建议写入 `.artifacts/pr/body.md` 后用 `gh pr create --body-file`）。

## 参考

- `.github/pull_request_template.md`
- [文档标准](../../../docs/AGENTS.md)
- [测试与检查](../../../docs/testing.md#测试与检查)
