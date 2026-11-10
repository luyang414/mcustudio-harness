# Agent Note: S1 review verdict

Status: implemented

## Problem

S1（`9a40161`，`77cb3cd..HEAD`，64 文件）以「115 用例 / 15 文件、全绿 gate」交付并请求签收。九条 gate 实测全部 exit 0，但绿色 gate 与真实正确性脱节：B1–B4 已用 `tsx` 实跑复现出错误副作用，且这些路径无一被现有 gate 覆盖。需要一个可复核的签收裁决与修复前的证据锚点。

## Decision

**S1 首轮评审不签收**；7 个阻断项全部按阻断处理，修复并复验后再审。复验结论见 `## Verification`：阻断项已闭合，评审方给出「可进入下一阶段」结论；最终签收与 PR review 由人类完成，见根 `AGENTS.md`。`packages/verifier`（L0）在 S1 中未被改动，依赖边界、提交卫生、13 类事件白名单、语义事件链、`propose_*` 零副作用、Verifier 三态与人工门禁不能翻 `failed` / `partial` 等结论已核实成立，不重复审查。

四项人类裁决（本 note 为其唯一归属）：

| # | 议题 | 裁决 |
|---|---|---|
| 1 | 别名绕过是否降级 | 不降级。「策略层不是沙箱」只能解释「为什么没有 OS 级隔离」，不能解释路径逃逸；`realpath` / junction / 短路径逃逸按阻断修复。仅「白名单内命令可读写任意路径」保留为建议项并标注依赖 S2a。 |
| 2 | S2 加固是否算 S1 范围 | 不算。`wx` 锁 / `fsync` / HMAC 标记为超前实现，S1 签收单不计入；S2 验收时重测并补跨进程 / junction 负向用例。S1 只对「事件可回放、可校验」负责。 |
| 3 | `vendor-provenance` 借鉴落地口径 | 只登记复制或移植（代码 / 样式 / 字体）。设计、协议、交互借鉴不登记；确需登记用 `kind: design-reference` 且 `changeSummary` 必须写「未复制代码」。S1 的 diff / executor 为自研，不新增条目。 |
| 4 | 未覆盖清单 | 全部补进：`interrupted` 收敛、attempt 上限、chat 多轮、`exec_command` 执行端。列为 S1 已知缺口，不阻塞签收但必须显式可见。 |

七个阻断项（完整清单；`文件:行号` 为证据锚点）：

| ID | 结论 | 证据锚点 |
|---|---|---|
| B1 | 真实写盘发生在审批后重校验之前 → 最终被拒绝的 apply 仍改磁盘 | `packages/approval-service/src/service.ts:85,139,149`；`packages/proposal-store/src/store.ts:214-218`；`docs/security.md:29`；`docs/testing.md:137` |
| B2 | `applyUnifiedDiff` 不校验 `oldStart-1 <= baseLines.length` 与 `newStart`，越界 hunk 静默写坏文件 | `packages/sandbox/src/diff.ts:44-100`（尤其 `:11`、`:67-70`、`:92-94`） |
| B3 | `SuccessContract.humanGate` 是死字段，`AgentHost.complete` 只读 Host 选项 → 契约声明的人工门禁被忽略 | `packages/verifier/src/types.ts:70`；`packages/agent-host/src/host.ts:87`；`packages/verifier/README.md:21`；`docs/requirements/public/current-baseline.md:234` |
| B4 | 路径边界三处逃逸：`..` sessionId、跨盘符 / UNC 绝对路径、目录 junction | `packages/event-store/src/store.ts:14`；`packages/proposal-store/src/store.ts:11`；`packages/proposal-store/src/hash.ts:28`；`packages/sandbox/src/file-executor.ts:31-36`；`packages/policy-engine/src/policy.ts:29` |
| B5 | 跨进程 `wx` 锁不保证互斥，且「已落地」无有效并发测试 | `packages/event-store/src/store.ts:55-87`；`packages/event-store/tests/store.test.ts:109-121` |
| B6 | `docs/testing.md` 内部自相矛盾、声明不实、违反文档标准 | `docs/testing.md:35,39,47,51,60,79,153,154`；`packages/event-store/README.md:12,17`；`packages/event-store/src/store.ts:36,217`；`docs/AGENTS.md:24,26,27,28` |
| B7 | 负向控制证据系统性失效 | `packages/approval-service/tests/service.test.ts:150-165`；`packages/agent-host/tests/host.test.ts:58-71,101-107`；`packages/event-store/tests/run-state.test.ts:53-61`；`packages/proposal-store/tests/store.test.ts:155-158` |

B1 要点：审批通道返回 `approved` 之后、真正写盘之前没有任何重校验；`prepare` 在审批前（`:85`），`onApply` 真实副作用（`:139`），`proposals.apply` 才做 expiry / diffHash / preconditionHash / 幂等重校验（`:149`）。审批等待期间 `input.diffHash` 被改，或提案过期，都会先写盘再被 `apply` 拒绝，返回 `apply-record-failed`，无 `tool.dispatched` / `tool.completed`，journal 留下悬空 `intent` 被 `pending()` 误报为崩溃残留，`isApplied=false` 使重试可能重复执行。违反 `docs/security.md:29`「重校验 → 执行」与 `docs/testing.md:137` M0-5 红线。缓解事实：执行使用深冻结 Proposal 而非 `event.input`，故不是经典「审 A 执行 B」，但补救不了 fail-closed 与一致性。

B5 要点：锁 mtime 只在获取时写一次、写入的 pid 从不读回、`finally` 无条件 `unlinkSync` 会删掉别的进程新建的锁、5s deadline 早于 10s stale 阈值；活锁超过 10s 被判 stale 删除后可与原持有者并发，各自 `loadTail` 读到同一 `lastSeq`，写出重复 seq / 互相覆盖半行。`store.test.ts:109-121` 是同进程顺序追加，把 `withLock` 整体换成 `return action()` 仍会通过，对互斥零验证；全仓无 `fork` / `worker_threads` 并发追加测试。

B6 要点：同一提交内 `docs/testing.md:47`「未覆盖（S2）：跨进程写锁 / `fsync`、事件签名」与 `:153`「已落地」并存；用例数 26 / 18 / 14 / 107 与实测 31 / 24 / 15 / 115 不符；覆盖率 86.1 / 77.5 / 92 / 92.1 与实测 86.47 / 76.99 / 91.54 / 92.28 不符；`:35`「覆盖率阈值未覆盖」、`:79`「核心包 100% 行覆盖」、`:154`「阈值 75/65/75/75 通过」三方冲突；`event-store/README.md:17`「追加与索引写入均 `fsync`」为假（全仓 `fsync` 仅 `store.ts:93` 一处）；`store.ts:36,217` 注释与同文件实现冲突；「（已落地）」「未覆盖（Sx）」「P1 修复 + S2 加固」「新增用例」与手写用例数违反 `docs/AGENTS.md` 的「不写实现状态标注」「写当前状态，不写变更史」「不手抄测试清单」「一个事实只写一处」。

B7 要点：「审批后篡改」用例从调用前就传 `diffHash:'tampered'`，在审批前的 `prepare` 被拒，通道从未 `ask`；Host 用硬编码 `changedFiles` / `hasChanged` 自述制造失败，非观测真实世界；「伪造链被哈希校验拒绝」用例实际断言 `verify().ok===true`；`..` 与跨盘符 / junction 负向用例缺失；`humanGate`、`partial`、`cancel`、`replaySession`、每次迁移落 `run.state_changed` 在 Host 层零用例。

## Alternatives considered

- **按全绿 gate 直接签收**：九条 gate 均 exit 0、`115 passed (15 files)` 属实，但 B1–B4 已实测产生错误副作用，gate 不覆盖，故否决。
- **把 B4 按「S1 是策略层、非 OS 沙箱」口径降级为建议项**：`packages/sandbox/README.md:3` 与 `docs/security.md:41` 确有披露，但人类裁决明确「策略层不是沙箱不能解释路径逃逸」，故否决；仅保留「白名单内命令可读写任意路径」为建议项。
- **把 S2 加固计入 S1 签收单**：`docs/requirements/public/current-baseline.md:320` 与 `docs/architecture.md:71` 把签名 / 防篡改排在 v2，故否决，标记超前实现并留 S2 重测。
- **把 diff / executor 作为「借鉴落地」登记进 `vendor-provenance`**：人类裁定只登记复制或移植，S1 为自研，故否决，不新增条目。
- **把评审结论写成 `docs/` 公开文档**（沿用根目录 `评审记录-*.md` 惯例）：需改 `docs/requirements/public-manifest.json` 并把安全缺陷细节公开，且造成一个事实多处写，故否决；本 note 为唯一归属。

## Consequences

处置顺序（人类指定）：diff 越界 → `humanGate` → 路径逃逸 → 拒绝写盘 → 门禁盲区；每项附负向用例。

复现证据（脚本位于本机 `%TEMP%`、不入库；统一入口 `pnpm exec tsx --tsconfig ./tsconfig.base.json <脚本>`，工作目录 `D:\WorkSpace\mcu\mcustudio-harness`）：

| 结论 | 脚本 / 命令 | 关键输出 |
|---|---|---|
| B1（两条触发） | `%TEMP%\mcu-review-repro.ts` | `MUTATE OUTCOME={"status":"rejected","code":"apply-record-failed"}`，`FILE_AFTER="void main(void) {\n  delay_ms(100);\n}\n"`，`EVENTS=["tool.proposed","approval.requested","approval.decided","error"]`，`DECISIONS=["rejected"]`；`EXPIRE` 同样写盘、`reason:"proposal expired"` |
| B2 | `pnpm exec tsx --eval "import { applyUnifiedDiff } from './packages/sandbox/src/diff.ts'; ..."`，base `a\nb\n`，diff `--- a/x` / `+++ b/x` / `@@ -100,0 +100,1 @@` / `+EVIL` | `RESULT="a\nb\n\nEVIL"`（无异常） |
| B3 | `%TEMP%\mcu-review-humanGate.ts` | `CONTRACT_humanGate=true, OPTIONS_humanGate=undefined => STATE=done, VERDICT=passed` |
| B4 junction | `%TEMP%\mcu-review-junction.ts` | `PHYSICAL_PATH=C:\...\mcu-outside-...\secret\target.txt`，`EXECUTED={"path":"link/secret/target.txt",...}`，`OUTSIDE_FILE_AFTER` 已被改写 |
| B4 跨盘符 + `..` | `%TEMP%\mcu-review-paths.ts` | `CROSS_DRIVE_READ={"path":"C:/Users/.../secret.env",...}`；`SESSION_DOOTDOT_CREATED=e193c6f3`；`PARENT_PROPOSALS_EXISTS=true` |
| B4 event-store `..` | `%TEMP%\mcu-review-evt-dotdot.ts` | `APPEND_DOTDOT=accepted`；`PARENT_EVENTS_EXISTS=true` |
| 建议项：非法契约卡死 | `%TEMP%\mcu-review-nonatomic.ts` | `STATE_AFTER_INVALID=awaiting_verification`；`RETRY_THREW=complete requires running` |
| 建议项：畸形签名 | `%TEMP%\mcu-review-sig.ts` | `VERIFY_THREW=RangeError: Input buffers must have the same byte length` |

评审后新增实证（B1 的第二条独立路径，根因不同）：`toolName` 伪装成 `propose_edit` 时 `PolicyEngine` 判 allow，`apply()` 完全跳过审批直接写盘。脚本 `%TEMP%\mcu-review-masquerade.ts` 输出 `CHANNEL_ASK_COUNT=0`、`OUTCOME={"status":"applied"}`、`EVENTS=["tool.proposed","tool.dispatched","tool.completed"]`（无 `approval.requested` / `approval.decided`）、文件已改。人类提出的「`apply` 阶段强制 `kind === 'apply'|'exec'`」对该路径有效；是否单列为第 8 个阻断项由人类裁定。B1 原复现与此无关：通道确实返回 `approved`，是审批之后的记账校验失败导致最终结果为 `rejected`，写盘已发生。

门禁盲区（与阻断项同批修）：`pnpm build` 输出约 740 条 duplicate-key warning 仍 exit 0（`tsconfig.base.json:16-100` 84 键仅 10 唯一、`tsconfig.json:32-36` 重复 `agent-host` reference、`vitest.config.ts:17-20` 重复别名）；14 个 `packages/*/tests` 文件不在 `tsconfig.scripts.json:8` 与包 tsconfig 的 include 内，需新增 `tsconfig.tests.json` 并入 `typecheck`；包依赖声明被 vitest alias 掩盖（`agent-host/package.json` 未声明 `sandbox`、`sandbox/package.json` 只声明 proposal-store、`event-store/tests/run-state.test.ts:6` 相对路径跨包导入），需 `verify:workspace-deps` 扫描 `packages/*/src/**` 的 `@agent-desktop/*` 导入与各自 `dependencies` 比对。

高优先建议（不阻塞签收但同批修）：补偿日志在 `onApply` 部分写盘时记 `aborted`、`proposals.apply` 失败时不记、`apply()` 不查 `pending()`；`journal.record` 在 try 之外使写入失败以未捕获异常退出；`complete()` 非法契约后状态卡在 `awaiting_verification` 且无法重试；`verify()` 遇畸形 64 字符 `sig` 抛 `RangeError`；`replaySession` 未先 `verify()`；`CommandExecutor` 的 stderr 截断标记 / 字节口径 / `-pe` 绕过 / 残留 `.mcu-tmp`；`AgentHostOptions.workspaceRoot` / `registry` 死选项；`context.compacted` 无 payload 白名单；`verifier.retried` / `run.started` 全仓从不发射；`docs/testing.md:57-58` 缺空行、`:68-70` 三连空行。

首轮复验条件：九条 gate 全 exit 0；`pnpm test:coverage` 不低于本轮 86.47 / 76.99 / 91.54 / 92.28；`pnpm build` 无 duplicate-key warning；补跑真实双进程并发追加与 junction 负向用例，断言无重复 seq、无半行、`verify().ok`；B1 补「审批 await 期间到期」「审批期间 input 被 mutate」「toolName 伪装」三条负向用例并断言磁盘未变；B2 补行号越界 / 畸形 hunk / 多 hunk / 混合换行 / Windows 绝对路径；B3 补 `contract.humanGate` 回归与对 `partial` / `failed` 调用 `human('approved')` 应抛错；B4 补 `..` / 跨盘符 UNC / junction；B7 每条验收规则至少一个有效负向用例且 Host `ctx` 由真实观测派生。实际复验结果见 `## Verification`。S2 验收时按裁决 2 重测 `wx` 锁 / `fsync` / HMAC。

## Verification

复验结论：7 个阻断项已闭合，评审方给出「可进入下一阶段」结论；最终签收与 PR review 由人类完成（根 `AGENTS.md`）。提交前实测证据如下，复现脚本位于本机 `%TEMP%`、不入库。

| 检查 | 命令 | 结果 |
|---|---|---|
| 全量门禁 | `pnpm lint` / `typecheck` / `test` / `build` / `verify:boundaries` / `verify:docs` / `verify:vendor` / `verify:secrets` / `verify:agent-notes` / `verify:workspace-deps` / `verify:build-warnings` / `test:coverage` | 12 条全部 exit 0 |
| 测试 | `pnpm test` | `139 passed (139)`，16 文件，无 skip |
| 构建告警 | `pnpm verify:build-warnings` | `build produced no warnings` |
| 覆盖率 | `pnpm test:coverage` | statements 86.25 / branches 77.02 / functions 93.05 / lines 91.72，阈值 75/65/75/75 全过 |
| 空白错误 | `git diff --check` | exit 0 |

修复前后同一输入对照（等价 red-green）：

| 阻断项 | 修复前 | 修复后 |
|---|---|---|
| B1 mutate / 过期 / `toolName` 伪装 | 写盘后返回 `apply-record-failed`，或 `status:applied` 完全跳过审批 | 三者 `FILE_UNCHANGED=true`，事件链停在 `error` / `tool-kind-denied` |
| B2 越界 / 畸形 hunk | `"a\nb\n\nEVIL"`、`@@ -1,2 +999,9 @@` 返回 `"a\nB\n"` | `beyond EOF` / `hunk expects 9 new lines, produced 2` / `invalid hunk target start: 0`；合法插入 `"a\nX\nb\n"` 不受影响 |
| B3 契约 `humanGate` | `STATE=done` | `STATE=awaiting_human_verification` |
| B4 proposal-store / journal `..` | `accepted`，全新父目录出现 `proposals.jsonl` / `apply-journal.jsonl` | `invalid sessionId: ..`，父目录无文件 |
| B4 跨盘符 `fingerprintFile` | 返回 `C:/...` 绝对路径，`IS_ABSOLUTE=true` | `path outside workspace` |
| B5 双进程并发 | 无有效并发测试 | `双进程并发追加：seq 连续且链完整`（20 事件 seq 1..20、`verify().ok`） |
| 建议项：畸形 `sig` | `RangeError: Input buffers must have the same byte length` | `{"ok":false,"count":1,"brokenAt":0,"reason":"signature mismatch","truncatedTail":false}` |

处置落点：B4 三处拒绝 `.` / `..` 点段的正则与 `isAbsolute(rel)` 守卫；B2 `newStart` / `newCount` 校验；B6 `docs/testing.md` 统一口径并落实裁决 2（加固标记超前实现、不计入签收单）与裁决 4（四项缺口进「S1 已知缺口」）；`event-store/README.md` 同步 30s / owner / 点段拒绝；`tsconfig.json` 去重复 reference；新增 12 条负向用例。裁决 3 未改 `vendor-provenance`（S1 自研，无复制/移植）。

遗留不阻断项：覆盖率 ratchet 的 `statements` / `lines` 相对首轮基线略降（无 gate 强制，配置阈值全过）；`complete()` 非法契约后状态卡在 `awaiting_verification`（涉及 L0 完成状态机，须走 `mcu-verifier-change` 并附负向证据）；`CommandExecutor` 的 stderr 截断标记 / 字节口径 / `-pe` 绕过 / `.mcu-tmp` 残留；`replaySession` 未先 `verify()`；`context.compacted` 无 payload 白名单；`verifier.retried` / `run.started` 未发射。
