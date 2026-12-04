# 工程模块边界重构计划

> 实施时按任务逐项执行，可使用 `superpowers:executing-plans` 或 `superpowers:subagent-driven-development`。每项保留独立验证结果。

**目标** 让新增文件、IPC、会话和 DSH 界面能力可以在对应模块内修改，并使依赖门禁能验证这些边界。

**架构** 先把现有依赖解析到源码，再用工作区文件验证 Main 与 Host 共用业务实现的方式。随后分离窗口和 Host 交接、Host 会话生命周期、renderer 会话激活及 DSH 界面注册。目录随职责归属调整。

**技术栈** TypeScript project references、pnpm workspace、dependency-cruiser、Electron IPC、Pi 适配、DSH 本地构建与 Vitest。

**依据** [总架构](../../architecture.md)、[Host 与工作区](../../subsystems/desktop-shell.md#host-与工作区)、[工作区文件协议](../../subsystems/desktop-protocol.md#工作区文件)和[缺陷防范](../../defensive-patterns/general.md)。开始每批前用 `git status --short --branch` 与相关差异复核当前工作树，保留其他正在进行的修改。

**执行基线** `main` 的 `182e726`（`feat: integrate board netlists into MCU sessions`）已包含板卡导入和本计划初稿，复核时工作树干净。每批从包含该提交的版本实施，0C 保留 `coding.ts` 的 `boardImportPath` 解析和校验。

## 全局约束

- 保持现有 IPC 通道、请求与回执、工作区 ID、索引和历史文件格式。现有用户操作及权限行为构成回归基线。
- 文件树与预览按窗口授权的工程读取。读盘前后核对归属，工程切换、Host 重启与会话激活各自推进。
- 会话切换、关闭、删除与队列投递维持现有顺序和持久化约束。迟到结果仅能交回仍拥有该请求的实例、工作区和会话。
- 保持 Pi 单一适配入口、DSH 本地源码复用和兼容 task 的完成语义。遵循[仓库规则](../../../AGENTS.md)与[测试矩阵](../../testing.md#测试与检查)。
- 每批使用定向单测和可复现的负向用例作为验收。真实窗口、Electron E2E、CDP 和安装包 E2E 按仓库规则仅在用户明确要求时运行。

## 批次与交付

| 批次 | 交付 | 前置 |
|---|---|---|
| 0 | 可解析的依赖图、递归声明检查、Coding 协议值循环拆分 | 已提交的基线 |
| 1 | 单一工作区文件实现，Main 和 Host 各自保留授权上下文 | 0 |
| 2 | 工作区 IPC 和活动 Host 的所有权收口，板卡共享入口按依赖独立迁移 | 1 |
| 3 | Host 会话生命周期与 renderer 激活分开验证 | 1，会话跨工程部分与 2 对齐 |
| 4 | DSH 知识库面板注册试点和构建覆盖验证 | 可独立于 2、3，避开同一文件中的在途修改 |

从 `182e726` 在独立工作树分支 `chore/module-boundaries-refactor` 实施。0A、0B、0C、1A 分别交付。每项的定向测试和适用门禁完成后停在人工代码审核点，审核意见处理完毕后进入下一项。后续按 2A、2B、3A0、3A1、3B、4 分别审核。以依赖方向、行为回归和新增能力的改动范围验收。

### 0A. 让依赖门禁识别 Host 公开入口

**位置** [依赖规则](../../../.dependency-cruiser.cjs)、[检查入口](../../../scripts/verify-boundaries.ts)、[现有解析配置](../../../tsconfig.base.json)、[Host 包导出](../../../apps/agent-host/package.json)。新增定向测试 `tests/verify-boundaries.test.ts`。

- [x] 先记录 `pnpm verify:boundaries` 的模块范围。用真实的 `@agent-desktop/desktop-host/workspace-files` 引用复核当前解析缺口，期望映射到 `apps/agent-host/src/workspace-files.ts`。长期测试在临时目录创建等价 `exports` 与源码，覆盖公开子路径名称和实际源码文件名不同的情况，并在移除一个导出后验证其映射同步消失。
- [x] 在 `scripts/verify-boundaries.ts` 提取可测试的 `loadHostExportPaths(repoRoot)` 和 `buildBoundaryConfig(repoRoot, tsconfigFile)`。从 Host `package.json` 的 `exports` 取本地编译入口，将 `./lib/<name>.js` 映射为 `apps/agent-host/src/<name>.ts` 并验证文件存在。保留原有路径映射，临时 tsconfig 带绝对 `baseUrl` 和至少一个真实的 `files` 项。另生成临时 `.cjs`，继承仓库规则并覆盖 `options.tsConfig.fileName`。CLI 以 `--config <临时 .cjs>` 调用 dependency-cruiser，通过 `finally` 清理临时文件。测试 import 脚本时不得自动执行 CLI。
- [x] 新增 `packages → apps`、Main 到 Host 业务源码两条规则，以及 Host 包名未解析检查。Main 的进程启动例外限定为 `main.ts → process.ts`，并单独检查当前 `require.resolve` 入口。用 `.dependency-cruiser-known-violations.json` 登记 Main 到 Host 规则产生的已有违规，按 dependency-cruiser 原生的 `from`、`to` 与规则记录保存。正常检查传 `--ignore-known <基线文件>`，维护时用 `--baseline <基线文件> --baseline-mode shrink-only` 或直接删除已迁移的条目。首次只收录这条 Main 规则的数据。
- [x] 用临时夹具验证已登记引用退出 0、新来源引用同一 Host 目标退出 1、唯一启动入口允许、内部包路径未解析时失败，以及删掉基线条目后旧关系不能重新进入。运行 `pnpm exec vitest run tests/verify-boundaries.test.ts` 与 `pnpm verify:boundaries`。同步[检查矩阵](../../testing.md#测试与检查)的依赖图验证入口。
- [x] 复核实际 `require.resolve` 形态，覆盖 Main 缺少入口、嵌套 worker 越界和启动导出缺失。桌面源码不得直接加载 Host 启动模块。检查真实 Host 公开子路径映射，并将过期基线条目纳入失败条件。

### 0B. 覆盖子目录与 renderer 的依赖声明

**位置** [声明检查](../../../scripts/verify-workspace-deps.ts)。新增定向测试 `tests/verify-workspace-deps.test.ts`。

- [x] 迁移前用临时包一次性复核根层扫描缺口。永久夹具覆盖 `src/feature/index.ts` 与桌面 `renderer/src/feature/View.tsx` 的未声明引用退出 1，输出所属包、引用路径及缺失依赖。已声明子路径和合法包内引用退出 0。
- [x] 将扫描提为 `scanWorkspaceDeps(repoRoot)`，CLI 读取结果并决定退出码。递归枚举第一方 `packages/*/src`、`apps/*/src` 和桌面 renderer 源码，覆盖 `.ts`、`.tsx`、`.cts`、`.mts` 和对应声明扩展。DSH vendor 由构建与来源门禁覆盖。用 TypeScript 识别 import、re-export、类型导入和可静态识别的动态导入或 require。将子路径归并到所属包，按清单包名识别自引用，接受常规、peer、optional 依赖并排序诊断。测试可导入扫描函数，退出码用 CLI 夹具验证。
- [x] 运行 `pnpm exec vitest run tests/verify-workspace-deps.test.ts` 和 `pnpm verify:workspace-deps`。同步[检查矩阵](../../testing.md#测试与检查)中的负向验证入口。

### 0C. 消除 Coding 与知识协议的值循环

**位置** [Coding 协议](../../../packages/desktop-protocol/src/coding.ts)、[知识协议](../../../packages/desktop-protocol/src/coding-knowledge.ts)、[包入口](../../../packages/desktop-protocol/src/index.ts)。新增 `packages/desktop-protocol/src/coding-context.ts`。

- [x] 将 `CodingActionContext` 和 `codingContextAt` 原样迁到 `coding-context.ts`，保留函数签名、字段检查及错误路径。从原模块透传导出，知识协议直接引用新模块。验证 Coding prompt 的 `boardImportPath` 解析与错误路径。
- [x] 用依赖图验证原有双向值依赖消失。增加规则拦截 `coding-knowledge.ts` 对 `coding.ts` 的运行时直接引用。负向夹具保留原来双向的值导入，正向夹具验证类型引用仍可通过。
- [x] 运行 `pnpm exec vitest run packages/desktop-protocol/tests/coding.test.ts packages/desktop-protocol/tests/coding-knowledge.test.ts packages/desktop-protocol/tests/frames.test.ts`、`pnpm typecheck` 和两项依赖门禁。将值循环回归命令纳入[检查矩阵](../../testing.md#测试与检查)的协议验证入口。

### 1A. 迁出共享工作区路径与文件实现

**位置** 新包 `@agent-desktop/workspace-fs` 的[入口](../../../packages/workspace-fs/src/index.ts)、[路径保护](../../../packages/workspace-fs/src/workspace-path.ts)、[工作区身份](../../../packages/workspace-fs/src/workspace-identity.ts)、[路径校验](../../../packages/workspace-fs/src/path-safety.ts)和[文件操作](../../../packages/workspace-fs/src/workspace-files.ts)。

- [x] 先跑现有路径和文件测试，记录已登记别名、目录 junction、受保护项、缺失 `stat`、二进制读取及分页限额的基线。把 `workspace-identity.test.ts`、`workspace-path.test.ts`、`path-safety.test.ts` 和 Host 的 `workspace-files.test.ts` 随实现迁入 `packages/workspace-fs/tests/`，直接测试新包。保留 Main 的窗口授权测试。
- [x] 维持 `workspaceFiles(root: string, request: WorkspaceFileOperation, registeredPath?: string): Promise<WorkspaceFileResult>` 签名和 `desktop-protocol` 契约。`workspace-files.ts` 从同包 `./workspace-path.js` 引用 `protectedWorkspaceName`。路径保护、canonical ID 和旧 ID 算法原样搬移。`workspacePath` 保持对工具路径和新建路径的语义，文件预览保持已登记别名、现存路径和缺失 `stat` 语义。正反例同时覆盖两条入口共有的越界、受保护路径和 junction 规则，另测各自的特有行为。
- [x] 让 Main、Host 和兼容工具从 `@agent-desktop/workspace-fs` 获取共享能力。迁移调用方后移除 `packages/agent-host` 中的旧路径入口和 Host 的 `./workspace-files` 导出，删除对应的依赖基线条目。门禁拒绝新包引用 `packages/agent-host` 源码或包名，包括未解析子路径。Main 的窗口授权与 Host 的 RPC 上下文检查继续在各自入口执行。
- [x] 在 `packages/agent-host`、`apps/agent-host`、`apps/desktop` 的包清单和 `tsconfig.json` 加入实际依赖及 project reference。根 `tsconfig.json` 加新包引用，`tsconfig.base.json` 和 `vitest.config.ts` 加源码映射。根 `package.json` 的 esbuild 入口加入 `packages/workspace-fs/src/index.ts`，通过 `pnpm install` 更新锁文件与工作区链接。
- [x] 先用 `pnpm exec vitest run packages/workspace-fs/tests apps/desktop/tests/scoped-workspace-files.test.ts apps/desktop/tests/local-workspaces.test.ts apps/desktop/renderer/tests/desktop-actions.test.ts` 验证新入口及消费者，再执行 `pnpm test`、`pnpm lint`、`pnpm verify:boundaries`、`pnpm verify:workspace-deps`、`pnpm typecheck` 与 `pnpm build`。用负向夹具验证新包到 `packages/agent-host` 的反向边被拒绝。
- [x] 核对 `tsc -b` 无引用错误，`packages/workspace-fs/lib/index.js` 和 `dist/workspace-fs/src/index.js` 存在。按 [桌面暂存脚本](../../../scripts/desktop-pack.mjs)的 `pnpm deploy --prod` 模式，在临时目录验证 Main 和 Host 能从各自的模块环境解析新入口。更新[架构地图](../../architecture.md#架构)与[检查矩阵](../../testing.md#测试与检查)的工作区文件入口。

**验收** 路径和文件操作各有一份实现，新包依赖图无边指向 `packages/agent-host`。Vitest 直读源码入口，编译和桌面暂存能解析编译入口。目标 Host 未就绪时，已登记工程仍能加载文件树和已打开文件。窗口失去访问权或工程重新绑定时，旧读盘结果丢弃。时序用可控 promise 和临时目录验证。

### 2A. 将工作区 IPC 和活动 Host 交接收口

**位置** [Main](../../../apps/desktop/src/main.ts)、[工作区运行时](../../../apps/desktop/src/workspace/runtime.ts)、[工作区 IPC](../../../apps/desktop/src/workspace/ipc.ts)、[候选 Host](../../../apps/desktop/src/workspace-host.ts)与[窗口登记](../../../apps/desktop/src/project-window-registry.ts)。

| 状态 | 所有者 | 读写边界 |
|---|---|---|
| 活动 `HostClient`、活动工程根、Host 绑定表 | `WorkspaceRuntime` | `current()` 给出同一时点的 client 与 root，`bindingFor(client)` 查询已登记 Host。启动、接管和重启统一交给 runtime 发布活动绑定 |
| 工程操作忙碌状态及文件过渡授权 | `WorkspaceRuntime` | 互斥操作在释放时唤醒挂起的焦点恢复。过渡绑定发起 frame、窗口、源工程、目标 `workspaceId` 和工程 key，`fileTransitionFor(frame)` 只返回对应 frame 的授权 |
| 窗口归属及真实窗口 | `ProjectWindowRegistry` 与 Main | Registry 管窗口到工程的登记，Main 管 Electron 窗口与焦点，IPC 经已登记窗口取范围 |

- [x] 由 `WorkspaceRuntime` 持有活动 Host 和工程根、Host 绑定、忙碌状态及文件过渡授权。初次启动、显式切换、兼容工作区切换、重启及焦点恢复通过同一入口发布活动绑定。需互斥的操作共用忙碌状态，释放后重新检查待恢复窗口的焦点。
- [x] 将 `desktop:workspace-files` 与 `desktop:dsh-open-workspace` 注册迁至工作区模块。两个 handler 共用过渡授权，复核发送方和读盘结果，并在切换完成或失败时清理授权。目标工程已有窗口时沿用现有路由。候选 Host 未就绪时保留当前视图，失败或被取代时释放候选。
- [x] 注册层回归覆盖候选就绪前的合法文件读取、不同帧或窗口拒绝、已有目标窗口无临时授权、合法过渡提交后交付迟到读取，以及失败后即使重试同一工程也丢弃原读取结果。运行 [Host 交接检查](../../testing.md#测试与检查)与 Main 文件授权、renderer 桌面动作测试。

### 2B. 拆分板卡解析、工程配置与知识锁的入口

**位置** [板卡共享入口](../../../packages/board/src/index.ts)、[Host 会话板卡装配](../../../apps/agent-host/src/board/project-board.ts)、[Host 工程配置读取](../../../apps/agent-host/src/project-config.ts)、[工程知识锁](../../../apps/agent-host/src/knowledge/project-lock.ts)、[Main 板卡保存](../../../apps/desktop/src/board-import/save.ts)和 [Main 工程配置](../../../apps/desktop/src/project-config.ts)。

- [x] 新增 `packages/board`，以 `@agent-desktop/board` 对 Main 和 Host 提供 `altium-protel2.ts`、`build-targets.ts`、`import-source.ts` 与快照读取/校验。把 `readProjectBoard` 的会话装配留在 Host，由它读取工程配置，将 `boardBinding`、硬件信息及配置无效状态交给板卡校验。板卡包只依赖协议及自身需要的基础能力。
- [x] Main 的板卡导入和 Host 的会话板卡工具改用共享入口，移除 `knowledge/index.ts` 中板卡重导出。知识锁的读写继续归知识域。保留板卡快照、工程配置与知识锁格式。按 1A 同样核对包声明、project references、Vitest、构建和暂存解析。
- [x] 运行 `pnpm exec vitest run packages/board/tests apps/desktop/tests/board-import-preview.test.ts apps/desktop/tests/project-config.test.ts apps/desktop/tests/knowledge-library-ipc.test.ts apps/agent-host/tests/coding-board-binding.test.ts apps/agent-host/tests/coding-knowledge-snapshot.test.ts`、两项依赖门禁及 `pnpm build`。验收图上板卡包无指向 Host 应用的依赖，Main 板卡功能由共享入口取得。

### 3A0. 定义 Host 会话运行状态的所有权

**位置** [Coding 服务](../../../apps/agent-host/src/coding-service.ts)、[会话句柄](../../../apps/agent-host/src/session/runtime.ts)、[轮次运行状态](../../../apps/agent-host/src/session/turn-runtime.ts)、[会话提交队列](../../../apps/agent-host/src/session/submission-queue.ts)、[提交日志](../../../apps/agent-host/src/coding-submissions.ts)、[会话知识状态](../../../apps/agent-host/src/knowledge/session-runtime.ts)和[附件](../../../apps/agent-host/src/coding-attachments.ts)。

| 状态组 | 写入与释放责任 |
|---|---|
| 会话身份与句柄 | `SessionRuntime` 拥有活动 ID、会话文件和当前句柄，封装打开、关闭和恢复所需资源。索引读取与持久化留在会话目录 |
| 轮次与运行状态 | 轮次执行拥有 turn、run、finalization 及改动跟踪。生命周期读取可切换条件，关闭时由轮次执行清理所属状态 |
| 队列与提交 | 提交流程拥有队列、投递、恢复和日志。生命周期读取交接条件，清理由提交流程执行 |
| 权限与问答 | 会话审批与问答各自拥有待处理请求和回执，关闭会话时执行失效与清理 |
| 知识绑定 | 会话知识逻辑拥有工程锁和轮次快照，删除确认后清理会话持久记录 |
| 附件 | 附件草稿管理拥有暂存文件和回执，按同会话重建或跨会话切换决定保留与恢复 |
| 模型绑定 | 现有模型绑定流程负责路由选择、凭据与初始化。切换或恢复通过会话运行操作调用 |

- [x] 先迁移会话身份与句柄，再逐组将 `closeCurrent` 的清理交给实际写入者。保留现有执行顺序和对外返回值。生命周期读取切换条件，通过各组操作交接状态。
- [x] 每组迁移后运行对应的会话、队列、预设、知识或执行回归。用同一会话预设重建保留附件和目标打开失败恢复原会话验证状态交接。

### 3A1. 收拢 Host 会话切换、关闭和删除

**位置** [会话生命周期](../../../apps/agent-host/src/session/lifecycle.ts)、[生命周期单测](../../../apps/agent-host/tests/coding-session-lifecycle.test.ts)和[运行状态单测](../../../apps/agent-host/tests/session-runtime.test.ts)。

- [x] 定义 `SessionLifecycleDeps` 为现有运行与目录操作的窄接口。`currentSession()` 读当前身份，`delivering()` 和 `queuePending(sessionId)` 分别读取待投递队列与提交日志占用状态，`switchBlockReason()` 汇总轮次和资源状态。`replaceSession()` 负责模型、Pi 句柄和附件的交接与回滚，`disposeSession()` 释放当前运行资源，`removeStoredSession()` 先持久化索引再清理资源。
- [x] 生命周期拥有串行队列、关闭去重和切换/删除顺序。删除当前会话前先成功打开替代会话，等待首轮提交门后重校验目标和队列。用 fake runtime 和临时索引测试队列占用拒绝、候选失败、先切再删、两次快速切换、重复关闭只释放一次。运行状态单测验证日志恢复后解除锁定、订阅释放顺序和轮次视图清理。
- [x] 运行新增生命周期和运行状态单测，以及 `pnpm exec vitest run apps/agent-host/tests/coding-sessions.test.ts apps/agent-host/tests/coding-queue-recovery.test.ts apps/agent-host/tests/coding-agent-presets.test.ts apps/agent-host/tests/coding-knowledge-snapshot.test.ts apps/agent-host/tests/coding-execution.test.ts`，用现有集成测试核对 Pi 资源、队列日志、附件和失败恢复。

### 3B. 拆分 renderer 的会话激活和文件处理

**位置** [DSH transport](../../../apps/desktop/renderer/src/adapters/desktop-client/transport.ts)、[会话激活](../../../apps/desktop/renderer/src/adapters/desktop-client/sessions/activation.ts)和[工作区文件](../../../apps/desktop/renderer/src/adapters/desktop-client/files/handlers.ts)。

- [x] `sessions/activation.ts` 独占 `sessionActivation` 串行尾和 `pendingActivations`，提供 `activate(target, workspaceId, signal, preview)` 与待激活状态查询。请求取消后保留进行中的 Electron 调用占位直到它真正结束，完成时只清理同一个 promise 的登记。实时视图仍由 `binding` 接收和发布，预设选择、审批及问答仍由各自流程写入。保持 `createDshTransport` 的公开接口和网关错误映射。
- [x] `files/handlers.ts` 接收已解析的工作区文件作用域、文件 bridge 与取消信号。迁移 `workspaceFiles/list`、`stat`、`read`、`readBytes` 和共用读取路径的 `changes`，保留工作区过渡通知和取消后丢弃迟到结果的判断。文件直接请求 Main，目标工程尚未可读时由过渡通知或工作区视图触发重试。
- [x] 运行 `pnpm exec vitest run apps/desktop/renderer/tests/session-activation.test.ts apps/desktop/renderer/tests/desktop-actions.test.ts apps/desktop/renderer/tests/session-history-dialog.test.ts`。验证两次快速选择、只读历史分页、旧请求取消、同工程较早调用结束后保留新登记、Host 替换时文件作用域与预设失败后保留草稿。

### 4. 用知识库面板试点 DSH 本地注册

**位置** [DSH 构建覆盖](../../../vendor/dsh-frontend/build.mjs)、[现有面板](../../../apps/desktop/renderer/src/mcu/KnowledgePackagesPage.tsx)、[DSH 工作区注册](../../../vendor/dsh-frontend/source/packages/client/ui-workspace/src/client/index.ts)。新增 `apps/desktop/renderer/src/mcu/register-knowledge-panel.tsx`。

- [ ] 新增 `registerKnowledgePanel`，收拢现有 `sidebar.panellist`、`main` slot、面板 ID 和导航监听。`build.mjs` 将该文件加入 `firstPartyInputs`，由现有 workbench 覆盖导入并调用一次。保留面板 API、关闭行为和进入时机。沿用现有 client module 的 `manifest.json` 依赖图。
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
