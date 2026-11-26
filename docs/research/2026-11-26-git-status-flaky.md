# Git 状态测试间歇失败：2026-11-26 观察

> 状态：历史快照，仅记录 2026-11-26 的测试观察，不构成当前约束或验收基线。

## 观察

在 embeddedskills 审计与路由改动期间，全量 `pnpm test` 出现两类 Git 状态相关间歇失败：

- `apps/agent-host/tests/coding-workspace.test.ts`
  - 期望 `state: 'not-repository'`
  - 实际 `state: 'failed'`
  - 断言位置：`distinguishes a non-repository from a clean repository and reports staged and untracked data`
- `apps/agent-host/tests/coding-revert-safety.test.ts`
  - 期望首次 commit 后 `preview.allowed === false`
  - 实际 `true`
  - 断言位置：`新仓库首次 commit 后也不再声称可撤回旧快照`

## 复跑结果

- 用户记录：全量 `pnpm test` 曾达到 **1,784 通过 / 36 跳过**。
- 本机同一工作树：全量运行仍出现过上述两类失败之一。
- `coding-revert-safety.test.ts` 单独运行曾 `25/25` 通过，也出现过单跑失败。
- `coding-workspace.test.ts` 单独运行曾 `12/12` 通过。

## 判断边界

- 失败集中在 Git status / revert 的测试时序，与 Skill 路由、YAML 解析、`embeddedskills` 内容改动无直接依赖。
- 尚未确认根因；不能把单次失败归因于 Skill 改动，也不能把全量测试称为稳定全绿。
- 按当前决定，保留全量测试门禁，暂不修复该 flaky；后续单独排查 Git 命令时序、临时目录清理和测试并行度。

## 复核命令

```bash
pnpm test
pnpm exec vitest run apps/agent-host/tests/coding-workspace.test.ts
pnpm exec vitest run apps/agent-host/tests/coding-revert-safety.test.ts
```

记录实际命令、退出码、失败断言和单独复跑结果；单次通过不等于问题消失。
