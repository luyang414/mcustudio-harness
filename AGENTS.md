# AGENTS.md

通用 Coding 桌面 McuStudio Harness（pre-alpha）。当前需求只有[产品与验收](docs/product.md)，工程事实入口见[工程手册](docs/engineering.md)，文档归属见[文档标准](docs/AGENTS.md)。

## 常驻规则

1. 只交付完整单主 Agent Coding 桌面；受控首版允许只读子智能体，不提供多主 Agent/团队编排。先从原 HTML 和注册图整体复用 DSH 前端，再做减法、连接 Pi；停止扩建旧简易工作台。见[产品目标](docs/product.md#产品目标)与[子智能体受控范围](docs/product.md#子智能体受控首版)。
2. Agent Loop、会话、Compaction 和 ResourceLoader 复用 Pi；只有 `packages/runtime-pi` 可以 import Pi SDK，领域代码不得依赖 Pi。见[架构](docs/architecture.md#架构)。
3. 基础 Coding 不要求契约、Proposal 或 Verifier；兼容 task 的 `done` 仍只由 Verifier 批准，模型轮次结束不代表任务验收。见[完成语义](docs/product.md#完成语义)。
4. 应用和工作区包禁止 import `@deepseek-ai/*` 运行时依赖；vendor 内部 ID 仅构建时解析到本地源码。移植同步 JSON/Markdown 来源台账并保留许可。见[复用边界](docs/architecture.md#dsh-复用边界)。
5. 不提交密钥；权限确认绑定实际参数，执行前重校验，拒绝/超时/取消不执行。Windows ACL 的 `partial` 必须在 UI 与文档明确显示。见[安全](docs/security.md#安全)。
6. 只维护两层规范：`docs/product.md` 管需求与验收；工程事实按 `docs/AGENTS.md` 的归属分层维护，`docs/engineering.md` 是工程入口/索引。`docs/research/` 只放带日期的冻结历史快照，不作为需求或实现依据，不形成修订链；技能只写操作，历史查 Git。见[文档标准](docs/AGENTS.md)。

## 路径与检查

真实目录职责见[架构地图](docs/architecture.md#架构)，启动见[开发运行](docs/development.md#开发运行)。常用 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`；按[检查矩阵](docs/testing.md#测试与检查)选择验证。

本地开发必须运行覆盖改动的单元测试；已通过且未受后续变更影响的检查不重复。桌面端到端测试仅在用户明确要求时运行，包括完整或定向 Electron / Playwright E2E、CDP 自测、安装包 E2E 和启动真实窗口的桌面冒烟；不得因 UI 改动、常规验收或技能要求自动运行，也不主动请求运行这些测试。

编辑文档使用 `mcu-doc`；声明检查通过、提交或 PR 前使用 `mcu-pre-push-checks`；改兼容完成契约使用 `mcu-verifier-change`。根 AGENTS 保持不超过 150 行，规则修改同步门禁或评审检查点。

分支与 PR 规则见 [CONTRIBUTING.md](CONTRIBUTING.md)：`feat/`、`fix/`、`docs/`、`chore/`；远端启用后不得直推 main，PR 需同仓库 Issue、required checks 和 human approval，Agent 不批准自身交付。
