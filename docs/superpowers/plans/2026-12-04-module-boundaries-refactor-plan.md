# 工程模块边界重构计划

> 实施时按任务逐项执行，可使用 `superpowers:executing-plans` 或 `superpowers:subagent-driven-development`。每项保留独立验证结果。

**目标** 让新增文件、IPC、会话和 DSH 界面能力可以在对应模块内修改，并使依赖门禁能验证这些边界。

**架构** 先把现有依赖解析到源码，再用工作区文件验证 Main 与 Host 共用业务实现的方式。随后分离窗口和 Host 交接、Host 会话生命周期、renderer 会话激活及 DSH 界面注册。目录随职责归属调整。

**技术栈** TypeScript project references、pnpm workspace、dependency-cruiser、Electron IPC、Pi 适配、DSH 本地构建与 Vitest。

**依据** [总架构](../../architecture.md)、[Host 与工作区](../../subsystems/desktop-shell.md#host-与工作区)、[工作区文件协议](../../subsystems/desktop-protocol.md#工作区文件)和[缺陷防范](../../defensive-patterns/general.md)。开始每批前用 `git status --short --branch` 与相关差异复核当前工作树，保留其他正在进行的修改。

## 全局约束

- 保持现有 IPC 通道、请求与回执、工作区 ID、索引和历史文件格式。现有用户操作及权限行为构成回归基线。
- 文件树与预览按窗口授权的工程读取。读盘前后核对归属，工程切换、Host 重启与会话激活各自推进。
- 会话切换、关闭、删除与队列投递维持现有顺序和持久化约束。迟到结果仅能交回仍拥有该请求的实例、工作区和会话。
- 保持 Pi 单一适配入口、DSH 本地源码复用和兼容 task 的完成语义。遵循[仓库规则](../../../AGENTS.md)与[测试矩阵](../../testing.md#测试与检查)。
- 每批使用定向单测和可复现的负向用例作为验收。真实窗口、Electron E2E、CDP 和安装包 E2E 按仓库规则仅在用户明确要求时运行。

## 批次与交付

| 批次 | 交付 | 前置 |
|---|---|---|
| 0 | 可解析的依赖图、递归声明检查、Coding 协议值循环保守拆分 | 当前工作树基线 |
| 1 | 单一工作区文件实现，Main 和 Host 各自保留授权上下文 | 0 |
| 2 | 工作区 IPC 和活动 Host 的所有权收口，板卡共享入口按依赖独立迁移 | 1 |
| 3 | Host 会话生命周期与 renderer 激活分开验证 | 1，会话跨工程部分与 2 对齐 |
| 4 | DSH 知识库面板注册试点和构建覆盖验证 | 可独立于 2、3，避开同一文件中的在途修改 |

首批交付以批次 0、1 为界。后续每批可以独立审查。文件行数、目录数量和包数量不作为验收指标。

### 0A. 让依赖门禁识别 Host 公开入口

**位置** [依赖规则](../../../.dependency-cruiser.cjs)、[检查入口](../../../scripts/verify-boundaries.ts)、[现有解析配置](../../../tsconfig.base.json)、[Host 包导出](../../../apps/agent-host/package.json)。新增定向测试 `tests/verify-boundaries.test.ts`。

- [ ] 先记录 `pnpm verify:boundaries` 的模块范围。用真实的 `@agent-desktop/desktop-host/workspace-files` 引用复核当前解析缺口，期望映射到 `apps/agent-host/src/workspace-files.ts`。长期测试在临时目录创建等价 `exports` 与源码，覆盖公开子路径名称和实际源码文件名不同的情况，并在移除一个导出后验证其映射同步消失。
- [ ] 由验证脚本基于现有 TypeScript 配置生成检查专用解析配置，保留原有路径映射，从 Host `exports` 的编译入口得到对应源码路径并校验目标存在。显式覆盖 `session-catalog`、`coding-session-queries`、`project-hooks`、`knowledge`、`workspace-files` 和 `process`。例如 `@agent-desktop/desktop-host/session-catalog` 对应 `apps/agent-host/src/coding-session-catalog.ts`，所以不能直接用一个通配符替换路径。临时配置退出时清理。项目引用按实际编译边界有需要再单独调整。
- [ ] 新增 `packages → apps` 禁止规则，Main 对 Host 的业务源码依赖按现有文件和目标建立可收缩基线。`desktop-host/process` 保留为应用装配入口。用临时夹具验证新增关系退出 1、进程入口与基线关系退出 0。夹具只放临时目录。
- [ ] 运行 `pnpm exec vitest run tests/verify-boundaries.test.ts` 与 `pnpm verify:boundaries`。检查源码解析、违规命中和退出码三个独立断言。

### 0B. 覆盖子目录与 renderer 的依赖声明

**位置** [声明检查](../../../scripts/verify-workspace-deps.ts)。新增定向测试 `tests/verify-workspace-deps.test.ts`。

- [ ] 在临时包的 `src/feature/index.ts` 与桌面 `renderer/src/feature/View.tsx` 各放一条未声明的内部包引用。断言现有检查漏报，新检查报告所属包、引用路径和缺失依赖。用已声明子路径和合法包内引用作为正向用例。
- [ ] 递归枚举各工作区包的源码目录和桌面 renderer 源码，覆盖 `.ts`、`.tsx`、`.cts`、`.mts` 和对应声明扩展。用已有 TypeScript 解析器识别源码中的 import、re-export、类型导入和静态可识别的动态导入或 require。将子路径归并到所属包，按实际包名识别包内引用。
- [ ] 运行 `pnpm exec vitest run tests/verify-workspace-deps.test.ts` 和 `pnpm verify:workspace-deps`。同步[检查矩阵](../../testing.md#测试与检查)中的负向验证入口。

### 0C. 消除 Coding 与知识协议的值循环

**位置** [Coding 协议](../../../packages/desktop-protocol/src/coding.ts)、[知识协议](../../../packages/desktop-protocol/src/coding-knowledge.ts)、[包入口](../../../packages/desktop-protocol/src/index.ts)。新增 `packages/desktop-protocol/src/coding-context.ts`。

- [ ] 将 `CodingActionContext` 和 `codingContextAt` 原样迁到 `coding-context.ts`，保留函数签名、字段检查及错误路径。从旧模块或包入口保留调用方所需的导出，知识协议直接引用新模块。
- [ ] 用依赖图验证原有双向值依赖消失。增加规则拦截 `coding-knowledge.ts` 对 `coding.ts` 的运行时直接引用。负向夹具保留原来双向的值导入，正向夹具验证类型引用仍可通过。
- [ ] 运行 `pnpm exec vitest run packages/desktop-protocol/tests/coding.test.ts packages/desktop-protocol/tests/coding-knowledge.test.ts packages/desktop-protocol/tests/frames.test.ts`、`pnpm typecheck` 和两项依赖门禁。

### 1A. 迁出共享工作区路径与文件实现

**位置** 新增 `packages/workspace/package.json`、`packages/workspace/tsconfig.json` 和相应源码入口。迁移 [路径保护](../../../packages/agent-host/src/workspace-path.ts)、[工作区身份](../../../packages/agent-host/src/workspace-identity.ts)、[路径校验](../../../packages/agent-host/src/path-safety.ts)、[文件操作](../../../apps/agent-host/src/workspace-files.ts)。接入根 `tsconfig.json`、`tsconfig.base.json`、消费者的包声明与 project references，并更新 `pnpm-lock.yaml`。

- [ ] 先跑现有路径和文件测试，记录已登记别名、目录 junction、受保护项、缺失 `stat`、二进制读取及分页限额的基线。用同一实现跑迁移前后的断言。
- [ ] 迁移函数至 Node 工作区包。维持 `workspaceFiles(root: string, request: WorkspaceFileOperation, registeredPath?: string): Promise<WorkspaceFileResult>` 签名，以 `desktop-protocol` 为数据契约。路径保护、canonical ID 和旧 ID 算法原样搬移。原 `@agent-desktop/agent-host` 的路径出口在仍有消费者时直接重导出。
- [ ] 将 `apps/agent-host/src/entry.ts` 和 `apps/desktop/src/main.ts` 接到同一个 `@agent-desktop/workspace` 入口。迁移调用方后移除 Host 的 `./workspace-files` 导出和门禁基线条目。Main 继续经 `readScopedWorkspaceFile` 判定窗口范围，Host 继续经自己的 RPC 上下文检查。
- [ ] 更新 [Host 文件测试](../../../apps/agent-host/tests/workspace-files.test.ts)和 [Main 文件测试](../../../apps/desktop/tests/scoped-workspace-files.test.ts)的 import。运行这两项及 `packages/agent-host/tests/workspace-identity.test.ts`、`packages/agent-host/tests/workspace-path.test.ts`、`apps/desktop/tests/local-workspaces.test.ts`、`apps/desktop/renderer/tests/desktop-actions.test.ts`。
- [ ] 运行 `pnpm verify:boundaries`、`pnpm verify:workspace-deps`、`pnpm typecheck` 与 `pnpm build`。用已编译的桌面消费者从自己的模块环境解析新入口，并核对桌面暂存应用的依赖清单包含新包。更新[架构地图](../../architecture.md#架构)。

**验收** 文件操作只有一份实现。目标 Host 未就绪时，已登记工程仍能加载文件树和已打开文件。窗口失去访问权或工程重新绑定时，进行中的旧读盘结果丢弃。相关检查使用可控 promise 和临时目录验证，无需依赖耗时阈值。

### 2A. 将工作区 IPC 和活动 Host 交接收口

**位置** [Main](../../../apps/desktop/src/main.ts)、[工作区和候选 Host](../../../apps/desktop/src/workspace-host.ts)、[窗口登记](../../../apps/desktop/src/project-window-registry.ts)。新增 `apps/desktop/src/workspace/ipc.ts`。保持现有[板卡 IPC](../../../apps/desktop/src/board-import/ipc.ts)和[工程创建 IPC](../../../apps/desktop/src/project-creation-ipc.ts)的注册方式。

- [ ] 先把 `desktop:workspace-files` 注册迁到工作区模块，注入 sender 校验、已登记工作区查找和现有文件读取入口。验证注册的 handler 仍在窗口授权变化时丢弃结果。
- [ ] 再将 `desktop:dsh-open-workspace` 和焦点恢复共享的 Host 交接移入工作区模块。由同一处发布活动 Host 与工程标识，窗口归属仍由 `ProjectWindowRegistry` 管理。候选 Host 就绪前保留旧视图，目标工程已有窗口时遵循现有窗口路由，失败或被后来请求取代时释放候选。
- [ ] 运行 `pnpm exec vitest run apps/desktop/tests/workspace-host.test.ts apps/desktop/tests/scoped-workspace-files.test.ts apps/desktop/tests/session-start.test.ts apps/desktop/renderer/tests/desktop-actions.test.ts`。核对已有目标窗口、切换失败、切换中焦点变化及读文件不等 Host 四种场景。采用同样注册方式逐域收拢其余 IPC，每域变更单独验证。

### 2B. 拆分板卡解析、工程配置与知识锁的入口

**位置** [Host 板卡快照](../../../apps/agent-host/src/board/snapshot.ts)、[工程知识锁](../../../apps/agent-host/src/knowledge/project-lock.ts)、[知识导出](../../../apps/agent-host/src/knowledge/index.ts)、[Main 板卡保存](../../../apps/desktop/src/board-import/save.ts)和 [Main 工程配置](../../../apps/desktop/src/project-config.ts)。

- [ ] 先把纯工程配置读取和知识锁操作分开，板卡快照只依赖所需的工程配置读取。给板卡解析、构建目标扫描与快照明确的板卡入口，移除 `knowledge/index.ts` 中已无调用的板卡重导出。
- [ ] 优先迁移两端直接消费的板卡解析和 DTO，再处理工程锁和知识库实现。每次迁移以消除一条不必要的跨域业务依赖为完成条件。保留原板卡快照格式、工程配置键和知识锁行为。
- [ ] 运行 `pnpm exec vitest run apps/desktop/tests/board-import-preview.test.ts apps/desktop/tests/project-config.test.ts apps/desktop/tests/knowledge-library-ipc.test.ts apps/agent-host/tests/coding-knowledge-snapshot.test.ts` 及两项依赖门禁。

### 3A. 收拢 Host 会话生命周期

**位置** [Coding 服务](../../../apps/agent-host/src/coding-service.ts)、[提交管理](../../../apps/agent-host/src/coding-submissions.ts)。新增 `apps/agent-host/src/session/lifecycle.ts`。

- [ ] 用确定性回归覆盖排队未投递时拒绝切换及当前会话删除，确认索引、队列和活动会话都保留。另验证候选会话打不开时原会话仍可恢复，两次快速切换按提交顺序处理。
- [ ] 先迁移已有的 `enqueueSessionChange` 与进行中的关闭请求。按当前顺序迁移切换、关闭、删除的协调逻辑。保留队列归提交管理、Pi 资源归会话装配的划分，由生命周期通过窄接口读取状态和发起释放。检查删除当前会话仍先成功打开替代会话，再持久化索引和清理旧数据。
- [ ] 运行 `pnpm exec vitest run apps/agent-host/tests/coding-sessions.test.ts apps/agent-host/tests/coding-queue-recovery.test.ts apps/agent-host/tests/coding-agent-presets.test.ts apps/agent-host/tests/coding-knowledge-snapshot.test.ts apps/agent-host/tests/coding-execution.test.ts`。检查目标会话预设变化、队列日志失败、附件保留和资源释放的行为。

### 3B. 拆分 renderer 的会话激活和文件处理

**位置** [DSH transport](../../../apps/desktop/renderer/src/adapters/desktop-client/transport.ts)。新增同层的 `sessions/activation.ts` 和 `files/handlers.ts`。

- [ ] 先迁移激活请求去重、取消、释放及迟到视图接收规则。保持 `createDshTransport` 的公开接口和网关错误映射。预设选择、审批、问答继续由各自流程拥有，激活模块只读取准备激活所需的状态。
- [ ] 将 `workspaceFiles/list`、`stat`、`read`、`readBytes` 从 RPC switch 移到文件处理模块。文件处理继续使用工作区作用域与取消信号，与目标会话激活分开调度。之后按同样方式拆其他领域，逐个核对请求与回执。
- [ ] 运行 `pnpm exec vitest run apps/desktop/renderer/tests/desktop-actions.test.ts apps/desktop/renderer/tests/session-history-dialog.test.ts`。验证两次快速选择、只读历史分页、旧请求取消、Host 替换时文件作用域与预设失败后保留草稿。

### 4. 用知识库面板试点 DSH 本地注册

**位置** [DSH 构建覆盖](../../../vendor/dsh-frontend/build.mjs)、[现有面板](../../../apps/desktop/renderer/src/mcu/KnowledgePackagesPage.tsx)、[DSH 工作区注册](../../../vendor/dsh-frontend/source/packages/client/ui-workspace/src/client/index.ts)、[输入清单](../../../vendor/dsh-frontend/manifest.json)。新增 `apps/desktop/renderer/src/product/knowledge/register.ts`。

- [ ] 把知识库面板现有的 `slots.inject('main', …)`、面板 ID 和导航监听收进一个第一方注册入口，保留现有 API、关闭行为和进入时机。沿用本地 DSH slot 契约，在一个构建注册点接入该模块。确实依赖上游布局的覆盖继续使用已固定版本的构建补丁。
- [ ] 将涉及试点面板的覆盖按上游目标登记。沿用 `replaceOnce` 与源码哈希校验，增加对试点覆盖是否进入实际产物的检查。用锚点移除和注册未加载两个负向样本区分替换失败与整段补丁未运行。
- [ ] 运行 `pnpm exec vitest run apps/desktop/tests/knowledge-library-ipc.test.ts apps/desktop/renderer/tests/project-panel-view.test.tsx`、`pnpm desktop:dsh:build` 和 `pnpm verify:vendor`。核对入口打进本地 DSH 产物且只注册一次。涉及移植源码或输入清单时同步来源台账。

## 后续拆分依据

- 会话目录和历史查询依赖现有的 Pi 适配与消息投影。待批次 3 明确索引、日志和投影的所有权后，再决定其共享位置。
- 工具链扩展保持统一的命令分类、审批和构建门禁。当新增工具链必须同时修改分类与构建输入时，再将该工具链的解析集中到一个模块。验证 Keil、CMake、GCC 和设备写入审批行为。[分类](../../../apps/agent-host/src/command-operation.ts) · [复用审批](../../../apps/agent-host/src/build-command-approval.ts)
- 协议层保留 IPC 与 Host 参数、结果校验。等同类新增方法实际出现重复装配，再从一个现有只读方法验证按域组织解析器的收益。

## 批次交接

- [ ] 每批复核独立差异，运行适用的门禁、定向测试及[测试矩阵](../../testing.md#测试与检查)要求的检查。包入口变更验证编译与程序解析，DSH 构建变更验证产物与来源。
- [ ] 将已落地的工程事实更新到[总架构](../../architecture.md)或对应子系统，并运行 `pnpm verify:docs` 与 `git diff --check`。
- [ ] 若该批出现行为回归，仅回退该批相关差异与对应门禁基线变化。复跑首个失败用例和本批基线，保留进入本批前的工作树改动。
