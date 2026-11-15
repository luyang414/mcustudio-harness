# 本轮改动的评审提交计划（不实际提交）

> 状态：历史快照，仅作历史参考，不构成当前需求或工程依据。

**分支**：`fix/session-tool-reliability`　**基线**：`2ce86ca`
**状态**：全部改动仍在工作树，**未提交、未暂存、未切分支**。本文只给评审拆分顺序，不执行提交。

## 0. 工作树边界（重要）

本轮审核期间，工作树另有 **`todo_write` 功能**的一批改动，不属于本计划范围，**不要并入本轮提交**：

- 源码：`apps/agent-host/src/coding-messages.ts`、`coding-system-prompt.ts`、`apps/desktop/renderer/src/adapters/desktop-client/projection.ts`、`packages/desktop-protocol/src/{coding,index,journal,snapshot}.ts`
- 测试：`apps/agent-host/tests/{coding-todos,coding-system-prompt}.test.ts`、`apps/desktop/renderer/tests/desktop-todos.test.ts`、`apps/desktop/e2e/dsh-todos.spec.ts`、`packages/desktop-protocol/tests/snapshot.test.ts`
- 文档：`docs/product.md` 与 `docs/engineering.md` 中 todo 相关段落

`docs/engineering.md` 同时含本轮口径更新与 todo 段落，提交 8 必须按 hunk 拆分，只取本轮相关段落。

## 1. 提交前检查（已执行）

| 检查 | 结果 |
|---|---|
| `git status --short --branch` | `fix/session-tool-reliability`；23 个已跟踪文件修改 + 6 个未跟踪文件 |
| `git diff --check` | EXIT=0（仅 CRLF 提示） |
| `pnpm verify:secrets` | secret scan passed（1858 files） |
| 构建产物/日志/依赖残留 | 无 |
| `pnpm test` | 154 files / **1335 passed / 1 skipped**（含 todo 功能测试，非本轮） |
| `pnpm typecheck` / `typecheck:scripts` / `lint` / `build` | EXIT=0 |
| `pnpm verify:docs`（含负向控制） | 23 public files；负向控制 EXIT=1 |
| `verify:boundaries` / `verify:workspace-deps` | EXIT=0 |

> 以上检查在最后一次代码改动后执行；之后只改了本文与计划文档，不影响结果。

## 2. 建议的提交顺序（8 个）

| # | 提交信息 | 内容 | 验证 |
|---|---|---|---|
| 1 | `feat(runtime-pi): 请求证据 v2（同会话跨重启可比的上下文版本）` | 持久密钥、双视角摘要、显式改写登记、`keyEpoch`、工作区外密钥目录守卫；B-1/B-2 两个审核修复 | `model-attempt-events`、`coding-wire`、`coding-queue-recovery`、`coding-usage`、`event-store` 回归 |
| 2 | `feat(runtime-pi): 失败尝试结果分类（不新增尝试计数）` | `outcome: no-assistant-message` + `ignorable` 写入、分析器 `attemptEvidence` 分类 | `model-attempt-events`（02 段）、`coding-trajectory-analysis`（02 段）、`coding-retry` |
| 3 | `feat(agent-host): MCP 文本结果有界取回与按字节分页` | `boundMcpContent`/`boundMcpResult`、`pageForUntrustedRead`、`read_output` 字节预算与不可信来源包装、MCP 分支接入 | `bounded-result`、`coding-mcp`、`coding-execution` |
| 4 | `feat(runtime-pi): 按触及目录注入规则（含 search_files 结构化路径）` | `scoped-instructions` 扩展触发面、`workspace-rg` 有界 `matchedPaths` | `scoped-instructions`、`coding-context`、`workspace-search` |
| 5 | `feat(runtime-pi): Skill 目录预算与压缩续接的省略提示` | `omittedCount` + 省略提示、续接超预算提示 | `skill-catalog`、`skill-carryover`、`coding-resources`、`coding-compaction` |
| 6 | `feat(scripts): 09′ 固定条件与多轮汇总（拒绝混算）` | `--config`/`--compare`、`conditionsEnforced`、`question` 标识符、偶数样本中位数、`runIndex`-only 拒绝、尺寸上限 | `coding-trajectory-analysis`（09 段）、`typecheck:scripts` |
| 7 | `test(agent-host): 只读/计划工具声明与 MCP 只读回归` | `coding-permission-scope`、`coding-mcp` 的模型入参断言 | 两个测试文件 |
| 8 | `docs: 工程手册状态、请求证据与 Skill/目录/取回口径` | `docs/engineering.md` 全部段落 | `pnpm verify:docs` |

## 3. 需要按 hunk 拆分的 6 个文件

这些文件包含多个逻辑改动；`git add -p` 时按以下锚点选择：

| 文件 | 提交 1 | 提交 2 | 提交 3/4 |
|---|---|---|---|
| `packages/runtime-pi/src/events.ts` | `BridgeContext.evidenceKeyDir/requestEvidenceV2`、`createRequestEvidence({...})`、`noteRewrite(...)` | `emit()`/`write()` 的 `ignorable` 参数、`finishAttempt` 的 `outcome` 行 | 提交 3：`UNTRUSTED_TOOL_RESULTS` 加 `read_output`、`wrapReadOutputResult()`、`tool_result` 分支 |
| `apps/agent-host/src/coding-service.ts` | `evidenceKeyDir` / `insideWorkspace` 守卫 | `sink.append` 第 4 参透传 | MCP `boundMcpContent` 分支 |
| `packages/agent-host/src/coding-tools.ts` | — | — | 提交 3：`pageByBytes` import + `read_output`；提交 4：`matchedPaths` 字段 |
| `scripts/analyze-coding-trajectory.ts` | — | 提交 2：`attemptEvidence`/`cancelledAttempts`/`noAssistantMessageAttempts`/`missingEndAttempts` | 提交 6：`ComparisonConditions`/`compareSummaries`/`conditionsFrom`/`parseArgs` |
| `packages/runtime-pi/tests/model-attempt-events.test.ts` | 请求证据与 B-1/B-2 用例 | 02 的结果分类用例 | — |
| `tests/coding-trajectory-analysis.test.ts` | — | 02 的分类用例 | 提交 6：`--compare`/条件用例 |

## 4. 不要纳入提交的文件

- `agent-lifecycle-detailed-report.md`、`agent-lifecycle-remediation-plan.md`、`agent-lifecycle-commit-plan.md`：本地交付/研究文档，含本机绝对路径，**不要提交**。如需入库先脱敏并移入 `docs/` 的公开清单范围。
- `.workbuddy/`、`.dsh-reference/`：已忽略的本地私有目录。

## 5. 建议的逐提交验证命令

```powershell
# 1
pnpm exec vitest run packages/runtime-pi/tests/model-attempt-events.test.ts apps/agent-host/tests/coding-wire.test.ts apps/agent-host/tests/coding-usage.test.ts apps/agent-host/tests/coding-queue-recovery.test.ts packages/event-store/tests/schema.test.ts packages/event-store/tests/store.test.ts
# 2
pnpm exec vitest run packages/runtime-pi/tests/model-attempt-events.test.ts tests/coding-trajectory-analysis.test.ts apps/agent-host/tests/coding-retry.test.ts
# 3
pnpm exec vitest run packages/agent-host/tests/bounded-result.test.ts apps/agent-host/tests/coding-mcp.test.ts apps/agent-host/tests/coding-execution.test.ts
# 4
pnpm exec vitest run packages/runtime-pi/tests/scoped-instructions.test.ts apps/agent-host/tests/coding-context.test.ts packages/agent-host/tests/workspace-search.test.ts
# 5
pnpm exec vitest run packages/runtime-pi/tests/skill-catalog.test.ts packages/runtime-pi/tests/skill-carryover.test.ts packages/runtime-pi/tests/coding-resources.test.ts apps/agent-host/tests/coding-compaction.test.ts
# 6
pnpm exec vitest run tests/coding-trajectory-analysis.test.ts && pnpm typecheck:scripts
# 7
pnpm exec vitest run apps/agent-host/tests/coding-permission-scope.test.ts apps/agent-host/tests/coding-mcp.test.ts
# 8
pnpm verify:docs && pnpm lint
```
