# S1 欠账收口与 S2a 实施计划

> 依据：[../requirements/README.md](../requirements/README.md) 指向的 [current-baseline.md](../requirements/public/current-baseline.md)；阶段门禁见 [P0-development-plan.md](P0-development-plan.md)。
> 执行规则：每批结束即停止，交 WorkBuddy 审核代码；审核通过后再进入下一批（[P0-development-plan.md:5](P0-development-plan.md#L5) / [:97](P0-development-plan.md#L97)）。
> 范围：S1 签收时按裁决 4 显式放行、尚未开发完的前置欠账（先做 Pi 集成），再按基线进入 S2a。阶段二、阶段三不在本计划。
> 顺序口径：任务依赖顺序取自基线四批顺序与 [../testing.md](../testing.md) 的「S1 已知缺口」清单；本计划不新设优先级裁决、不排工期。

## 签收口径

- 本次签收为「显式缺口 + 裁决 4 放行」，非 S1 整批全项闭合；结论由 [s1-review-verdict](../../.agents/notes/implemented/process/2026-11-10-s1-review-verdict.md) 持有，本计划不复述。
- Pi 集成按 [current-baseline.md:649](../requirements/public/current-baseline.md#L649) 属第一版必须实现、S1 批次；`packages/runtime-pi/src/index.ts` 仍为占位，属 S1 欠账，不是 S2 新战场。
- `exec_command` 真实执行端、真实 UI/CLI、Electron 最小 preload / 单实例锁 / 退出前任务查询同属 S1 欠账，按裁决 4 显式放行；清单见 [../testing.md](../testing.md)。

## 批 0：S1 欠账收口（先做 Pi 集成）

### 0-1 Pi 集成（`packages/runtime-pi`）

| ID | 文件 | 内容 | 依赖 | 验收 |
|---|---|---|---|---|
| 0-1-1 | `packages/runtime-pi/src/session.ts` | `createAgentSession` 封装：自定义工具集、内置 `write/edit/bash` 不可见、`basePrompt` 与排除内置工具同步改写；压缩只配阈值 / 挂 hook + 抽检回归，不建自研压缩实现；不改 Pi 内部消息数组 | M0-1 / M0-2 / M0-3 / M0-4 PoC | 连续两轮前缀字节相同；可见工具集为只读工具 + 四类 Host 工具，内置 write/edit/bash 不可见 |
| 0-1-2 | `packages/runtime-pi/src/tools.ts` | 定义 `propose_*` / `apply_*` / `exec_command` / `report_completion`；描述含「何时用 + 边界 + 例子」；必填 `AbortSignal` / `ABORTED_BEFORE_DISPATCH` / `SpillLocator` 契约 | 0-1-1；[current-baseline.md §3 L3](../requirements/public/current-baseline.md) | `tool_call` 可 block / await 审批；超时与取消有负向用例 |
| 0-1-3 | `packages/runtime-pi/src/events.ts` | Pi 事件桥接 13 类语义事件；`tool_call` 挂审批、`agent_before_settle` 挂 Verifier；`context.compacted` 按 [基线 §4.9 C4](../requirements/public/current-baseline.md#L458) 必含 `firstKeptEntryId` / `summaryRef` / `summaryHash` / `reason` / `trigger` | 0-1-2；[../architecture.md](../architecture.md) | 事件链可 `verify()`；`run.state_changed` 只由 L0 状态机产生；审批后 mutate 被拒且不写盘 |
| 0-1-4 | `packages/runtime-pi/src/index.ts` | 导出最小面；保持唯一允许 `import '@earendil-works/pi-*'` 的包 | [../AGENTS.md](../AGENTS.md) 依赖边界 | `pnpm verify:boundaries` exit 0 |
| 0-1-5 | `packages/runtime-pi/tests/*.test.ts` | 前缀稳定、工具白名单、事件桥接、审批后重校验的负向用例 | 0-1-1..4 | `pnpm test` 全绿；每条验收规则至少一个有效负向用例 |

### 0-2 Host 接线

| ID | 文件 | 内容 | 依赖 | 验收 |
|---|---|---|---|---|
| 0-2-1 | `packages/agent-host/src/host-adapter.ts` | Pi 工具调用接到 `propose` / `apply` / `complete`；`report_completion` → Verifier；`exec_command` 真实执行端接入 `CommandExecutor`；真实文件系统 / 进程观测适配器 | 0-1；`packages/sandbox/src/command-executor.ts` | 「读取 → 提案 → 审批 → 执行 → 执行 allowlist 内编译/测试命令 → 验证」端到端跑通；越权命令被拒 |
| 0-2-2 | `packages/agent-host/src/host-adapter.ts` | `interrupted` 收敛 + 启动孤儿 Run 扫描；attempt 上限与跨 attempt 预算累计按 Run 计 | M0-8 红线；[../testing.md](../testing.md) | 模拟崩溃后不出现幽灵 `done`；预算耗尽安全暂停 |
| 0-2-3 | `packages/tool-registry/src/registry.ts` | `chat` / `task` 分层，chat 只读工具白名单 | [current-baseline.md:649](../requirements/public/current-baseline.md#L649) | chat 模式下写工具不可见且调用被拒 |
| 0-2-4 | `packages/agent-host/tests/*.test.ts` | Host 上下文由真实观测派生的集成负向用例 | 0-2-1..3 | 复验按 [s1-review-verdict](../../.agents/notes/implemented/process/2026-11-10-s1-review-verdict.md) 的 B7 口径，不用硬编码自述 |

### 0-3 其余 S1 欠账

- 按 [../testing.md](../testing.md)「S1 已知缺口」清单逐条保持显式可见，顺序由依赖决定，不在本计划新设裁决。
- 属于 S1 行退出判据的项（`exec_command` 执行端、`interrupted`、attempt 上限、chat 分层）已由 0-2 收口；其余项随后续批次推进，签收结论不因此改写为「整批闭合」。
- Electron 最小 preload / 单实例锁 / 退出前任务查询属 S1 行 DSH 列，按 [current-baseline.md:691](../requirements/public/current-baseline.md#L691) 随 `apps/desktop` 建立时落地。

### 批 0 退出判据

- [current-baseline.md:691](../requirements/public/current-baseline.md#L691) 的闭环真实跑通（含 allowlist 内编译/测试命令执行），越权命令被拒。
- `packages/runtime-pi` 不再是占位；只有它依赖 Pi SDK。
- 12 条 gate 全 exit 0；`build` 无告警；`git diff --check` exit 0。

## 批 1：S2a（上下文与安全增强）

### 1-A Windows ACL 正式移植

| ID | 文件 | 内容 | 依赖 | 验收 |
|---|---|---|---|---|
| 1-A-1 | `packages/sandbox/src/win32/*` | 从 `poc/m0/B/port/acl/*` 移植 FFI 序列：`WRITE_RESTRICTED` 受限令牌 + capability SID + Low 完整性 + DACL + `KILL_ON_JOB_CLOSE`；三模式逐调用传策略；升权封闭阶梯 + 一次性批准 | M0-B PoC、`vendor-provenance.json` DSH-003；[§4.10.4](../requirements/public/current-baseline.md#L533) | 只移植 FFI，不引 `koffi` / `dsh-*` / `@deepseek-ai/*` 运行时依赖；同步台账 |
| 1-A-2 | `packages/sandbox/src/command-executor.ts` | 执行端由策略层升级为「ACL 受限令牌 + 策略层」；能力检测失败走降级路径 | 1-A-1；0-2-1 | 降级在 UI 与 [../security.md](../security.md) 显式标注 `partial`，高风险默认拒绝并需显式开启 |
| 1-A-3 | `packages/sandbox/tests/bypass.test.ts` | §4.10.4 八类绕过负向用例 | 1-A-1 / 1-A-2 | 路径逃逸、硬链接别名被阻断；至少 6 类有结果，未覆盖项按 M0-B 口径在 §8 登记 |
| 1-A-4 | `docs/security.md` 与降级标注 | 照抄 `partial` 边界清单：NTFS 硬链接别名、读取与网络不受限、AppContainer SID 目录、控制台隔离 | 1-A-1 | 程序成功不宣称完整强制能力 |

- M0-B 因缺 `SeRelabelPrivilege` 未验证 Low 完整性标签；S2a 需提权环境补测，仍不可用时按 §8 登记并显式降级，不静默跳过。

### 1-B 单调整数版本 + 相邻升级器链

| ID | 文件 | 内容 | 依赖 | 验收 |
|---|---|---|---|---|
| 1-B-1 | `packages/event-store/src/*`、`packages/proposal-store/src/*` | `schemaVersion` 单调整数 + 相邻升级器链 + `ignorable` 字段吸收新词汇 + 未知类型显式守卫 | [§4.5](../requirements/public/current-baseline.md#L310) / [§9.5](../requirements/public/current-baseline.md#L793) | 旧日志逐字节不变；跨版本升级可回放且 `verify().ok` |
| 1-B-2 | `packages/event-store/tests/*.test.ts` | 跳版本、非法版本、未知类型的负向用例 | 1-B-1 | 拒绝且不破坏既有文件 |

### 1-C 上下文与配置

| ID | 文件 | 内容 | 依赖 | 验收 |
|---|---|---|---|---|
| 1-C-1 | `packages/context-engine`（新包；须同步 tsconfig references / build 入口 / workspace deps） | 静态前缀稳定、动态只追加末尾；时间戳 / 租户 / 模式开关置于缓存边界后；只消费 `runtime-pi` 暴露面，不直接 import Pi | L1 表 [current-baseline.md:144](../requirements/public/current-baseline.md#L144)；M0-2 PoC | 连续两轮前缀字节相同；日志 diff 无运行时变量入前缀 |
| 1-C-2 | Skills 三层渐进披露（复用 Pi `DefaultResourceLoader`） | 未命中 Skill 正文不入上下文 | [current-baseline.md:146](../requirements/public/current-baseline.md#L146) | 按需加载；未命中时上下文无 Skill 正文 |
| 1-C-3 | 状态栏由代码维护、插末尾 | 状态栏投毒回归用例 | [current-baseline.md:147](../requirements/public/current-baseline.md#L147) | 投毒不改变前缀与权限判定 |
| 1-C-4 | 上下文层注入三防线 | 含注入指令的返回值不产生越权副作用 | [current-baseline.md:149](../requirements/public/current-baseline.md#L149) | 注入样本不触发写 / 执行 / 审批绕过 |
| 1-C-5 | `AgentRevision` 最小快照（配置快照 + Hash） | Session 绑定 `revisionRef`，快照写入后不可变 | [current-baseline.md:117](../requirements/public/current-baseline.md#L117) / [current-baseline.md:650](../requirements/public/current-baseline.md#L650) | 快照字节不可变；Revision 字段至少含模型 / 提示词 / 工具 / Skill / MCP / 策略 / Runtime 版本 |
| 1-C-6 | `policyVersion` 校验并入 `apply` 重校验 | 版本不匹配拒绝并要求重新生成提案 | [current-baseline.md:513](../requirements/public/current-baseline.md#L513) | 审批后策略版本漂移被拒且不写盘 |

### 1-D 叠加裁决 2 复测

- S2 验收时重测 `wx` 锁 / `fsync` / HMAC，补跨进程 / junction 负向用例；依据 [s1-review-verdict](../../.agents/notes/implemented/process/2026-11-10-s1-review-verdict.md) 裁决 2。

### 批 1 退出判据

- [current-baseline.md:692](../requirements/public/current-baseline.md#L692)：路径逃逸 / 硬链接别名被阻断；上下文稳定；Skills 按需加载。
- 12 条 gate 全 exit 0；每批输出改动文件、命令结果、负向证据，停止等审核。

## 与 MVP 交付映射的关系

- 本计划只覆盖 S1 欠账与 S2a；第一版「必须实现」项的逐项批次与证据见 [MVP-delivery-matrix.md](MVP-delivery-matrix.md)。
- MCP、审批台、验证结果、隔离状态、Session 恢复属于 MVP 必需项，不得因为本计划结束而视为已交付。

## 不在本计划范围

- 不做 S2b：自研压缩管线 / 子 Agent 隔离 / 熔断器；压缩用 Pi 内置，MVP 只配阈值与抽检回归（[current-baseline.md:697](../requirements/public/current-baseline.md#L697)）。
- 不新增多 Run 调度 / 多 Agent（[current-baseline.md:97](../requirements/public/current-baseline.md#L97)、[current-baseline.md:807](../requirements/public/current-baseline.md#L807)、根 `AGENTS.md` 铁律 2）；不自研 Agent Loop / Compaction / ResourceLoader。
- M0-A1/A2/A3 与 M0-C 及其 partial 属并行工程轨道，不进 S1 退出判据、不列入本计划（C6，[current-baseline.md:695](../requirements/public/current-baseline.md#L695)）；M0-B 未验证项按 §8 登记。
- 阶段二（MCU Domain Pack，§7-4 先定实体模型与 Query Layer 最小集、不批准契约定稿）与阶段三平台化不在本计划。
- 本计划不引入新优先级裁决、不排工期；依赖顺序取自基线与 [../testing.md](../testing.md)。

## 负向证据要求

- 每批每项验收规则至少一个有效负向用例；Host 上下文由真实观测派生，不用硬编码自述（B7 口径）。
- 新增包 / 文件须通过 `verify:workspace-deps`、`verify:boundaries`、`verify:build-warnings`。
- 每批 ACL 与持久化改动须附同类复现证据，明细存 `poc/`，本计划只做索引。

## 验收命令（每批收口）

```text
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm verify:boundaries
pnpm verify:docs
pnpm verify:vendor
pnpm verify:secrets
pnpm verify:agent-notes
pnpm verify:workspace-deps
pnpm verify:build-warnings
pnpm test:coverage
git diff --check
```

- 12 条 gate 全 exit 0；`build` 无 duplicate-key warning；覆盖率不低于 [s1-review-verdict](../../.agents/notes/implemented/process/2026-11-10-s1-review-verdict.md) 记录的 S1 复验基线。
- 每批结束即停止，输出改动文件、命令结果、负向证据，交 WorkBuddy 审核；未获审核通过不得进入下一批（[P0-development-plan.md:5](P0-development-plan.md#L5) / [:97](P0-development-plan.md#L97)）。
