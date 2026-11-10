# AGENTS.md

通用 Agent 桌面端（工作标题 `Agent Desktop`，pre-alpha），Pi SDK + 自研 Electron/Vue 壳。本文件是 Agent 的常驻规则索引；细节一律链接到对应 home，不在此复述。

## 必读入口

- 当前需求基线：`docs/requirements/README.md`（`Current-Baseline` 指针）
- 架构：`docs/architecture.md`
- 开发：`docs/development.md`
- 测试：`docs/testing.md`
- 安全：`docs/security.md`
- 文档标准：`docs/AGENTS.md`

## 仓库地图

- `apps/desktop`：Electron main / preload / renderer
- `apps/agent-host`：Agent Host 进程
- `packages/domain`：领域模型（不依赖 Pi）
- `packages/runtime-contracts`：`RuntimeAdapter` / `EventCursor` / Capabilities
- `packages/runtime-pi`：唯一允许依赖 Pi SDK 的包
- `packages/verifier`：`SuccessContract` / Verifier / RegressionSet
- `packages/event-store`：语义事件 JSONL + 索引
- `packages/proposal-store`：不可变 Proposal
- `packages/context-engine` / `tool-registry` / `skill-manager` / `mcp-manager`：上下文与能力接入
- `packages/policy-engine` / `approval-service`：权限与审批
- `packages/artifact-manager` / `model-manager`：交付物与模型配置
- `packages/sandbox`：S1 最小受限执行器 / S2a Windows ACL
- `capabilities/`：内置工具与领域包
- `infrastructure/`：数据库 / 存储 / 安全
- `docs/`：权威文档
- `.agents/skills/`：可复用工作流（P0-b 落地）
- `.agents/notes/`：决策记录（P0-b 落地）
- `.github/`：模板与 CI（P0-b 落地；远端接入后生效）
- `scripts/`：机械门禁

## 常用命令

```sh
pnpm install
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm verify:boundaries
```

## 三条铁律

1. **L0 契约层最先落地，不得后移。** `SuccessContract` / Verifier / 完成状态机 / `RegressionSet` 是 S0 第一批（见 `docs/testing.md`）。
2. **先外后内。** 第一版单 Agent；不自研 Agent Loop / Compaction / ResourceLoader，复用 Pi 内置能力。
3. **模型不能批准自己的完成。** 只有 Verifier 能把 Run 置 `done`；人工门禁只能确认 Verifier 已通过的结论。

## 依赖与来源边界

- `packages/domain` 禁止依赖 Pi。
- 只有 `packages/runtime-pi` 可以 import `@earendil-works/pi-*`。
- 任何包禁止 import `@deepseek-ai/*` 运行时依赖。
- 每次 DSH / Pi 移植：P0-a 期间先更新 `vendor-provenance.md`；P0-b 起同时更新 `vendor-provenance.json` 与 Markdown 视图。
- 包 scope 的 P0 占位为 `@agent-desktop/*`；最终 npm scope 随品牌名裁决。

## 文档与决策归属

- 架构 / 开发 / 测试 / 安全：`docs/`
- 持久决策的理由与替代方案：`.agents/notes/`（P0-b 落地）
- 可复用工作流：`.agents/skills/`（P0-b 落地）
- 一个事实只写一处，其他地方只链接。

## 提交与 PR

- 分支：`feat/`、`fix/`、`docs/`、`chore/`。
- PR 模板：`.github/pull_request_template.md`（P0-b 落地）；PR 必须引用同仓库 Issue。
- 必须通过 required checks、至少 1 个 human approval；禁止直接 push `main`（远端接入后生效）。
- 提交前执行 `mcu-pre-push-checks` skill，并记录实际命令与结果（P0-b 落地后生效；P0-a 阶段直接用 `pnpm` 命令）。
- Agent 不得自行批准自己的完成；PR 的 review 必须由人类完成。

## 安全与凭据

- 不提交密钥；敏感数据脱敏，原始值走加密外置引用。
- 写操作统一走 Proposal：`propose_*` 不审批，`apply_*` / `exec_command` 在真正执行前审批；审批后禁止 mutate。
- 沙箱能力降级（S1 / S2a `partial`）必须在 UI 与文档中显式标注。

## 编辑本文件

- 只放每次会话都需要的规则；每条 1–3 行，并链接到它的 home。
- 修改规则必须同步 gate 或 review 检查点；不要在本文件写教程或架构细节。
