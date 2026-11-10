---
name: mcu-pre-push-checks
description: Use when preparing to commit, push, open a pull request, or claim checks pass in mcustudio-harness — selects the smallest checks that cover the changed surface and records the evidence.
---

# MCU Pre-Push Checks

## 何时使用

在提交、push、开 PR、更新 PR 描述，或向人类声称「检查通过」之前使用。目标是跑**与改动相关的最小证据**，不是无脑跑全量。

## 输入

- `git status --short --branch`
- `git diff --stat`（或与目标 base 的完整 diff）
- 改动涉及的路径与行为面

## 步骤

1. 确认工作区与分支：`git status --short --branch`。
2. 按改动面选择检查：
   - 任意 TypeScript / 构建配置：`pnpm lint`、`pnpm typecheck`、`pnpm test`。
   - 构建入口或包结构：`pnpm build`。
   - 依赖方向、package.json：`pnpm verify:boundaries`。
   - `vendor-provenance.json` / 移植资产：`pnpm verify:vendor`（P0-b 起）。
   - `.agents/notes/`：`pnpm verify:agent-notes`（P0-b 起）。
   - `docs/` 或公开文件：`pnpm verify:docs`（P0-b 起）。
   - 密钥/凭据相关：`pnpm verify:secrets`（P0-b 起）。
3. 只运行选中的命令；不要默认跑全量套件或重复已通过的命令。
4. 记录每条命令、退出码与关键输出；失败时先修复，不要 push 后指望 CI 掩盖。

## 检查清单

- [ ] 工作区/分支已确认
- [ ] 检查范围覆盖改动的行为面
- [ ] 每条命令都有实际输出与退出码
- [ ] 负向证据（如本次改动涉及 gate）已记录到 `docs/testing.md`
- [ ] 未提交密钥、构建产物或 private 归档

## 输出 / 证据

给出一张「命令 → 结果」表，并把需要长期保留的证据写入 `docs/testing.md` 的对应小节。

## 参考

- `docs/testing.md`
- `docs/development.md`
- `docs/plans/P0-development-plan.md`
