# 项目侧栏与共享知识版本实施计划

> 本计划保留迁移当时的范围。后来撤下独立构建页签，当前会话编译入口见[桌面渲染适配](../../subsystems/desktop-renderer.md#工程资料与知识库)。

- 状态：Phase 1–4 已实现并通过单元/构建检查；1024/1440 窄栏布局与真实切版待用户授权后做桌面验收
- 日期：2026-11-30
- 范围：工程/硬件从会话页签迁到右侧「项目」页签；工程数据按工程共享；知识包版本由工程锁决定，轮次启动时捕获；历史取证与卸载保护
- 不在本次：构建页迁移、多主 Agent、外设写入、知识包 OS 隔离、真实 Electron/Playwright E2E（仅在明确要求时运行）

## 1. 已确认决策

| 决策 | 结论 |
|---|---|
| 数据归属 | 工程和硬件属于当前工程，不属于会话 |
| 右栏形态 | 一个「项目」页签，内部承载「工程 / 硬件」 |
| 共享状态 | 同一工程的所有会话共享一份工程数据 |
| 知识版本 | 工程锁是唯一当前版本；轮次启动时捕获；运行中的轮次不切换 |
| 历史回执 | 回执保留当时的版本与指纹，证据跟回执走 |
| 构建 | 继续留在会话；构建命令、输出和状态按会话记录 |
| 切换影响 | 切版本影响下一轮；当前轮、历史回执和已打开证据不静默改版本 |

## 2. Phase 1：工程入口与共享状态

### 2.1 目标

先把「工程」和「项目知识库 Skill」搬进右侧「项目」页签，按工程根加载和缓存；移除会话顶部「工程」页签。「硬件」在 Phase 1 只保留占位入口，Phase 2 接入。

### 2.2 右栏注册与入口

- `sidebar.right.pane.tab` 只负责内容渲染；页签类型、打开入口和 guide 入口要同时注册。
- 注册「项目」页签：
  - `kind: mcu-project`
  - 标题「项目」
  - guide 入口包含名称、说明和打开动作
  - 空白会话也能打开
  - 关闭后可从右栏 guide 或页签菜单重新打开
- 移除会话顶部 `mcu-project` 页签；不改变「构建」页签。
- 页签打开状态按会话保存可以接受，但数据缓存必须按工程根，不按 `sessionId`。

### 2.3 工程共享数据层

新增 renderer 工程状态层，供工程卡片和知识库卡片共用：

```ts
interface ProjectStoreState {
  projectRoot: string
  overview: ProjectInfo
  knowledge: KnowledgeSkillsView
  revision: number
  loadedAt: number
}
```

规则：

- 缓存键使用 Main 确认的规范化工程根，例如 `projectInfo.root`，不能用用户输入或未解析路径。
- 同一工程的两个卡片共用一次读取，不分别请求 `projectInfo` 和 `knowledgeSkills.list`。
- 同一工程的并发 `load` 合并为一个在途 Promise；不同工程不合并。
- 每次加载带递增 generation；工程切换、配置变化、知识库变更都会使旧响应作废。
- 右栏关闭不立即清缓存；切换工程时按新根加载，旧根响应丢弃。

### 2.4 加载、刷新与失效

加载时机：

- 右侧「项目」页签首次打开
- 窗口获得焦点、`visibilitychange` 变为可见
- 当前工程切换
- `mcustudio.json` 变化
- 知识库安装、锁定、解锁、移除
- 工程资料保存成功
- 工程骨架生成或导入成功

监听改造：

- 现有 `watchProjectClockConfig` 按目录监听 `mcustudio.json`，保留。
- `createProjectClockWatch` 现在按 `projectRoot + sessionId` 打开监听；Phase 1 改为按工程通知，Phase 2 硬件复用同一个工程级通知。
- 不再由每个会话分别注册同一工程的时钟监听。

### 2.5 过期保存检测

当前问题：

- `saveProjectDetails` 会检查写入过程中文件是否变化，但请求没有携带用户打开表单时读到的版本。
- 完整配置写入已有 `expectedSha256` 预览校验；普通工程资料保存还没有接入同一层保护。

Phase 1 要求：

- `ProjectInfo` 暴露当前配置 revision（内容 hash 或等价稳定修订号）。
- `ProjectDetailsPatch` 或保存请求携带打开表单时的 `revision`。
- Main 在 `desktop:project-details-save` 中校验请求的 revision 与当前文件一致；不一致返回明确错误，不写入。
- `saveProjectDetails` 在最终写入前再次复核 revision。
- 表单保存失败后保留用户输入，提示重新读取；不得静默覆盖。

验收：

- A、B 两个会话都打开旧值；A 先保存成功；B 再提交被拒绝，重新读取后看到 A 的值。
- 外部编辑器修改 `mcustudio.json` 后，B 的旧表单提交同样被拒绝。
- 旧客户端不带 revision 时，至少不能绕过 Main 的最终一致性检查。

### 2.6 Phase 1 验收

- 空白会话可打开「项目」右栏；关闭后能重新找到入口。
- 同工程两个会话看到相同的料号、封装、知识库锁和安装列表。
- 右栏只发起一次工程读取，两个卡片使用同一份结果。
- 切换工程后不显示旧工程数据；迟到响应不覆盖新工程。
- A 修改料号/封装，B 聚焦工程后看到新值；B 用旧 revision 保存被拒绝。
- `mcustudio.json` 外部修改触发刷新。
- 1024×768 和 1440×900 下右栏可用，无横向溢出。
- 会话顶部不再显示「工程」页签。

## 3. Phase 2：硬件跟随工程

### 3.1 目标

把「硬件」接入同一「项目」页签，改为读工程锁，不再依赖会话快照；移除会话顶部「硬件」页签。

### 3.2 项目模式硬件接口

- 增加项目模式请求：

```ts
hardware.views({ projectRoot, source: 'project' })
```

- Main 继续用 `buildProjectForSender` 核对窗口工程归属，不接受 renderer 自报的工程根覆盖。
- 不再要求 `sessionId`、`coding.knowledgeBinding` 或 `agentPreset`。
- 读取路径：
  - `syncProjectKnowledgeReference` / `readProjectKnowledgeLock`
  - 当前料号与封装
  - 匹配的知识包版本与指纹
  - 当前时钟输入与 revision
- worker 返回后复核：
  - 工程根未切换
  - 窗口仍属于该工程
  - 知识锁版本与指纹未变化
  - 时钟 revision 未变化
  - 响应不是旧 generation
- 失败统一提示“硬件视图已过期，请重试”，不显示旧结果。

### 3.3 渲染与状态

- `HardwareView` 接受 `projectRoot` 和 `source`，不再用 `view.sessionId` 判定归属。
- 窄栏与宽栏共用同一份数据和筛选状态；拖宽不重新请求。
- `onChanged` 按工程根订阅，Phase 1 的工程级 `mcustudio.json` 监听直接复用。
- 右栏提供引脚、外设、时钟摘要；面板不提供独立放大入口。
- 1024 宽度下不横向溢出；筛选和当前页签在切换分段或拖宽后保持。

### 3.4 旧会话模式处理

- Phase 2 移除会话硬件页后，检查 `hardware.views(sessionId)` 的实际生产调用方。
- 历史回执取证走独立 `knowledge` source 接口，不使用 `hardware.views`。
- 没有生产调用方时删除会话模式；保留协议兼容或测试夹具时，必须标明非生产路径。
- 不把会话快照重新引入项目模式。

### 3.5 Phase 2 验收

- 同工程两个会话看到同一份硬件数据，不重复加载、不闪回旧版本。
- A 修改时钟，B 聚焦后看到同一份数据。
- 工程锁版本切换后，右栏显示新版本；旧硬件响应被丢弃。
- 硬件页拖宽前后筛选和页签保持不变。
- 会话顶部不再显示「硬件」页签；「构建」仍保留。

## 4. Phase 3：切版、取证与卸载

### 4.1 按实际开轮捕获

- 排队消息在实际派发时读取新工程锁；排队期间不提前捕获。
- `steer` 沿用正在执行的轮次，不重新取版本。
- 轮次开始捕获：
  - 知识包版本与内容指纹
  - 料号与封装
  - 查询默认时钟输入
- 同一轮两次 RCC 查询必须使用同一份时钟输入，不能第一次读工程文件、第二次读新配置。
- 版本变化后，首个模型调用前同时切换：
  - `SKILL.md` 和知识技能目录
  - 工具闭包与工具提示
  - 本轮系统提示中的知识说明
- 现有 Skill 路径和工具在会话创建时装配；直接调用 `refreshResources()` 不足以完成切换。需要增加可重建资源集的轮次准备路径，或在切换版本时重建候选 Pi 会话并原子替换。
- 如果请求 schema 变化，必须让模型重新读取对应 `SKILL.md`，不能继续用旧请求字段。

### 4.2 历史取证按回执授权

- UI 继续传回执里的 pin。
- Host 不再要求该 pin 出现在当前会话绑定中；改为从该会话实际历史回执解析 pin。
- 同一会话有 v1、v2 两种回执时，两种证据都能按各自版本和指纹读取。
- 卸载 v1 后：
  - v1 回执继续显示
  - v1 证据明确标记不可用
  - 不回退到 v2，不伪造证据
- 拒绝 renderer 传入会话中不存在的任意 pin。

### 4.3 整轮卸载保护

- 轮次开始时在捕获版本的同一事务里取得临时引用/lease。
- 轮次结束、失败、取消或 Host 退出时释放。
- 工程从 v1 切到 v2 后，旧轮次仍持有 v1，直到该轮结束；两次工具调用之间不能被卸载。
- 现有单次查询 lease 保留；整轮 lease 与查询 lease 使用同一卸载判定。
- 迁移旧的 `session` 卸载引用：
  - 新代码不再创建 session pin 引用
  - 撤掉启动时 `reconcileSessionKnowledgeReferences` 重建 session 引用的路径
  - 旧快照保留兼容读取，但不再用于新轮次
  - 清理无法对应现存会话的旧 session 引用

### 4.4 Phase 3 验收

- 同工程两个会话使用同一当前版本。
- A 切换工程锁；B 的排队消息在派发时使用新版本。
- B 正在执行或 `steer` 的轮次继续使用启动时版本。
- 同一轮两次 RCC 查询时钟输入一致。
- 新会话不再写执行用 session 快照或 session 卸载引用。
- v1、v2 回执证据分别可读；v1 卸载后 v1 明确不可用，v2 不受影响。
- v1 轮次运行期间卸载 v1 被阻止，轮次结束后可卸载。

## 5. Phase 4：清理、文档与测试矩阵

- 移除会话顶部「工程」「硬件」页签和对应 session 依赖。
- 删除项目面板不再使用的会话绑定状态和 UI 提示。
- 更新：
  - `docs/subsystems/desktop-renderer.md`
  - `docs/subsystems/knowledge-skills.md`
  - `docs/subsystems/desktop-protocol.md`（如 IPC 契约变化）
  - `docs/testing.md` 测试矩阵
- 检查旧 IPC、旧字段、旧监听和旧 session 引用是否有生产调用；没有则删除。
- 运行 `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm desktop:dsh:build`、`pnpm verify:docs`。
- Electron / Playwright E2E 仅在用户明确要求时运行。

## 6. 文件影响概览

| 区域 | 主要文件 |
|---|---|
| 右栏与工程面板 | `vendor/dsh-frontend/build.mjs`、`ProjectWorkspaceView.tsx`、新增项目面板/状态层、`WorkspacePanels.module.css` |
| 工程保存 | `apps/desktop/src/main.ts`、`project-config.ts`、`project-details.ts`、renderer 表单 |
| 工程监听 | `project-clock-watch.ts`、`main.ts` |
| 硬件 | `hardware-views-contract.ts`、`preload.cts`、`main.ts`、`HardwareView.tsx`、`HardwarePage.tsx`、`ClockView.tsx` |
| 知识轮次 | `coding-service.ts`、`packages/runtime-pi/src/session.ts`、`knowledge/project-lock.ts`、`knowledge/bound-query.ts` |
| 取证与卸载 | `coding-service.ts`、`skill-store.ts`、`SessionKnowledgeEvidence.tsx`、`main.ts` 启动恢复 |
| 测试 | 工程状态层、右栏入口、保存冲突、硬件项目模式、轮次版本、历史证据、整轮 lease |

## 7. 风险与控制

| 风险 | 控制 |
|---|---|
| 右栏过窄，硬件不可读 | 窄栏摘要；1024 宽度验收 |
| 右栏页签按会话保存，数据被误按会话缓存 | 缓存键只用 Main 确认的工程根；测试切会话不重复加载 |
| 迟到响应覆盖新工程 | generation + abort；切换工程和配置失效都作废旧请求 |
| 多会话并发保存覆盖 | 请求携带 revision；Main 最终写入前复核；冲突保留用户输入 |
| 切版本后模型仍用旧 Skill/工具 | 轮次准备同时切换资源、工具闭包和提示；必要时重建候选会话 |
| 同一轮时钟输入漂移 | 轮次启动时与版本一起捕获料号、封装、默认时钟 |
| 历史证据串版本 | Host 从该会话实际回执解析 pin；卸载后明确不可用 |
| 旧 session 引用长期阻止卸载 | 迁移并停止重建；新代码使用轮次 lease |
| 删除会话模式硬件后仍有用例依赖 | Phase 2 先按实际调用方核对，再删除；保留非生产测试夹具时标明 |

## 8. 实施顺序

1. Phase 1：右栏入口、工程共享状态、按工程监听、过期保存检测；移除顶部「工程」。
2. Phase 2：硬件项目模式、右栏展示；移除顶部「硬件」。
3. Phase 3：轮次捕获、资源切换、历史取证、整轮卸载保护。
4. Phase 4：清理、文档、测试矩阵和全量检查。

Phase 1 完成并通过验收后，再评审 Phase 2；Phase 3 风险最高，单独提交和回归。
