# 测试政策

## 分层

| 层 | 目的 | 状态 |
|---|---|---|
| Unit | 包内行为、边界、错误路径、并发/清理 | P0 起 |
| Contract（L0） | `SuccessContract` / Verifier / 状态机 / RegressionSet | P1（S0 第一批） |
| Integration | Host + Pi + Tool/MCP 的真实组合 | P1 |
| Snapshot（Trace Replay） | 不调模型、不执行工具，按语义事件离线重建 | P1 |
| Packaging smoke | 真实入口/打包产物 | P2 |

## 验证世界，不验证自我报告

- E2E 必须重新读文件、重跑命令或检查外部状态；不能只断言 Agent 输出里的关键词。
- 只 Mock 昂贵或不确定的边界（LLM、网络、时钟），下游保持真实实现。
- 每条验收规则至少有一个「故意无效」的用例，证明该规则会失败。
- 测试资源在用例内创建并在 `afterEach` 释放，失败/超时也要清理。

## L0 契约测试（P1）

必须覆盖：

- `passed` / `partial` / `failed` 三态；
- 一票否决（`vetoes`）立即 `failed`，不重试；
- 预算耗尽（`maxTokens` / `maxElapsedMs` / `maxCost`）；
- 假成功：模型声称完成但无实际文件改动，Verifier 必须判失败；
- `report_completion` 只置 `awaiting_verification`，永不直接 `done`；
- `partial` 必须列出 `unmetItems`，`retryable` 恒 false。

## Trace Replay（P1）

- 只做 Trace Replay：不调用模型、不执行工具，按已记录语义事件重建时间线。
- `context.compacted` 必须能用 `firstKeptEntryId` / `summaryRef` / `summaryHash` 重建压缩后模型可见上下文边界。
- 不做 Execution Replay；不承诺重新执行得到相同结果。

## 覆盖率

- P0 不设硬阈值；P1 起核心包（`verifier` / `event-store` / `proposal-store` / `sandbox`）100% 行覆盖。
- 整体覆盖率只升不降（ratchet）；覆盖率是必要条件，不是行为正确性的充分证据。

## P0 门禁证据

每个 P0 gate 的负向测试（命令、退出码、日志/截图）记录在本节，GitHub 远端接入后同步到 PR 的 Testing 部分。

| Gate | 负向测试 | 结果 |
|---|---|---|
| `pnpm lint` | 临时文件写语法错误 `const x = ;` → exit 1；删除后 clean run exit 0 | ✅ 2026-11-10 |
| `pnpm typecheck` | 临时文件写 `const notAString: string = 1` → exit 1；删除后 clean run exit 0 | ✅ 2026-11-10 |
| `pnpm test` | 临时测试 `expect(1).toBe(2)` → exit 1；删除后 clean run exit 0 | ✅ 2026-11-10 |
| `pnpm build` | 同类型错误 fixture → exit 1；删除后 clean run exit 0 | ✅ 2026-11-10 |
| `pnpm verify:boundaries` | 在 `packages/domain/src/__boundary_fixture__.ts` 写入 `import '@earendil-works/pi-coding-agent'` → exit 2；删除后 clean run → exit 0 | ✅ 2026-11-10 |
| `pnpm verify:vendor` | 删除 `vendor-provenance.json` DSH-001 的 `sourceCommit` → exit 1；恢复后 clean run exit 0 | ✅ 2026-11-10 |
| `pnpm verify:agent-notes` | `proposed/process` 写 `Status: implemented` → exit 1；`archived/process` 写 `Status: implemented` → 通过；`rejected/process` 无理由 → exit 1 | ✅ 2026-11-10 |
| `pnpm verify:docs` | `docs/README.md` 追加断链 → exit 1；`public-manifest` 加入 `docs/requirements/archive/private-test.md` → exit 1；移出 `docs/security.md` → exit 1（required public file missing）；private archive 断链不扫描 | ✅ 2026-11-10 |
| `pnpm verify:secrets` | 未跟踪文件不扫描（`.env` 创建被本机安全策略阻止，用普通未跟踪文件验证）→ exit 0；`git add` 后 fake `sk-...` → exit 1；删除并 reset 后 clean run exit 0 | ✅ 2026-11-10 |

### 本轮复现日志（摘要）

```text
verify:docs  + docs/README.md broken link        -> exit 1, "broken relative link missing-public-file.md"
verify:docs  + public-manifest private path      -> exit 1, "private path must not be in public-manifest"
verify:docs  + remove docs/security.md           -> exit 1, "required public file is missing"
verify:agent-notes + wrong lifecycle status      -> exit 1, "Status does not match proposed"
verify:agent-notes + rejected without reason     -> exit 1, "rejected note must carry a non-empty reason"
verify:vendor + missing sourceCommit             -> exit 1, "DSH-001: missing sourceCommit"
verify:secrets + tracked fake ghp_ token         -> exit 1, "GITHUB_TOKEN"
verify:secrets + untracked file                  -> exit 0
```

## B8 5 分钟 Agent 演练

2026-11-10 记录：

1. 从 `AGENTS.md` 定位到 `docs/requirements/README.md`、`docs/architecture.md`、`docs/development.md`、`docs/testing.md`。
2. 按 `docs/development.md` 执行 `pnpm typecheck`（包含 `typecheck:scripts`）与 `pnpm test`，均 exit 0。
3. 按 `mcu-pr-description` 模板写出 Motivation / Changes / Testing / Checklist / AI Usage 五段骨架并回读。
4. 总耗时约 4 分钟，无阻塞。
