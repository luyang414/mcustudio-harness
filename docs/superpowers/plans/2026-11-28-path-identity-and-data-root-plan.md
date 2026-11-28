# 路径身份与数据根迁移计划

## 1. 背景

打开工程会在工程根生成 `.mcu-desktop`，其中混有会话、事件、提交回执、编辑快照、MCP 配置和旧的权限迁移标记。长期数据放在工程里会污染厂商 SDK 目录、受工程可写权限影响，也容易被压缩包或误提交带走。

同时，路径身份在多个位置各算各的：`LocalWorkspaces`、`coding-service`、`project-window-registry` 分别计算 workspaceId 或工程键；有的用 `resolve`，有的用 `realpath`；Windows 之外的平台也被统一小写。开发版和打包版的 Electron userData 又分别是 `%APPDATA%\@agent-desktop\desktop` 和 `%APPDATA%\McuStudio Harness`。

本计划先统一路径身份、边界检查和默认路径，再分阶段迁移数据。Phase 1 不改变任何数据位置；Phase 2 迁移用户级数据；Phase 3 迁移工作区状态；Phase 4 补设置、文档和收尾。

## 2. 目标与非目标

目标：

- 最终目标是一个存在的工程只有一个规范路径和一个 workspaceId；Phase 1 只统一比较键和窗口身份，持久化 workspaceId 继续使用旧公式，Phase 2 再切换并迁移，避免提前孤立旧授权和会话状态。
- 长期用户数据放 `~/.mcustudio-harness`；Electron/Chromium profile 继续放 `%APPDATA%\McuStudio Harness`；Pi 的凭据和全局资源继续放 `~/.pi/agent`。
- 工程目录只保留团队共享配置：`mcustudio.json`、`.pi/prompts`、`.agents/skills`。
- 旧 `.mcu-desktop` 只读兼容并迁移，不再新建。
- 所有用户级路径、状态路径和资源路径都经过同一套绝对路径、realpath 和工程外校验。
- 迁移只复制不删除；失败不阻塞启动，且可以回退到旧目录。

非目标：

- 不处理旧 `~/.mcustudio`；它与本产品是两套 schema。
- 不把 Chromium profile 搬进 `.mcustudio-harness`。
- 不迁移或改写 Pi CLI 的 `~/.pi/agent`。
- 不在本计划内自动运行 Electron/Playwright E2E；需要用户明确授权。
- 不在 Phase 1 改变持久化 workspaceId 或目录位置。

## 3. 已确认决策

| 项 | 决策 |
| --- | --- |
| 产品数据根 | `~/.mcustudio-harness`，支持 `MCUSTUDIO_HOME` 覆盖 |
| Electron profile | 继续 `%APPDATA%\McuStudio Harness`，不搬进 home |
| Electron userData | 开发版与打包版通过 `app.setName` + `productName` 统一 |
| Pi profile | 继续 `~/.pi/agent`，只拆资源目录与状态目录 |
| 工作区状态 | `<home>/workspaces/<workspaceId>/` |
| 项目共享配置 | `mcustudio.json`、`.pi/prompts`、`.agents/skills` |
| MCP 配置 | `<stateRoot>/mcp.json`，`MCU_MCP_CONFIG` 是绝对路径单文件覆盖 |
| Phase 1 workspaceId | 继续使用旧公式；realpath 只用于比较、窗口和边界，不参与持久化 ID |
| Phase 2 workspaceId | 切换为规范 ID，持久化到 `workspaces.json`，旧 ID 别名读取并迁移 |
| DSH 草稿 | 留在 `%APPDATA%` profile 的 `Partitions`/`Local Storage`；home 的 `drafts/` 只放产品级证据草稿 |
| 旧 `.mcu-desktop` | 兼容读取，首次打开复制到新状态根，保留原目录 |
| 旧 `~/.mcustudio` | 不处理 |
| 回退语义 | 默认回到迁移时快照；迁移后新数据需先导出，不自动反向合并 |
| 实施顺序 | Phase 1 先合；Phase 2、3 分开评审 |

## 4. 目标布局

```text
%APPDATA%\McuStudio Harness\        # Electron/Chromium profile、DSH 草稿、localStorage
~/.mcustudio-harness\
  preferences.json
  workspaces.json
  session-state.json
  permission-grants.json
  mcp-trust.json
  project-resource-grants.json
  settings-document.json
  credentials/
  embeddedskills/tools.json
  workspaces/<workspaceId>/
    workspace.json
    config/sessions.json
    config/coding-capabilities.json
    config/model.json
    agent/sessions/*.jsonl
    events/
    submissions/
    outputs/
    revisions/
    mcp.json
  knowledge/
  downloads/
  cache/
  logs/
  drafts/
  backups/
~/.pi/agent\                        # 凭据、models、全局 prompts、全局 skills、AGENTS
<project>\
  mcustudio.json
  .pi/prompts/
  .agents/skills/
```

| 路径 | 存什么 | 不存什么 |
| --- | --- | --- |
| `%APPDATA%\McuStudio Harness\Partitions\dsh-local`、`Local Storage` | DSH composer 草稿、当前会话选择、renderer localStorage | 产品会话 JSONL、知识库、授权 |
| `~/.mcustudio-harness/drafts/` | MCU evidence 草稿和默认保存目录 | Chromium localStorage、DSH 会话选择 |

## 5. 现有路径问题

| 问题 | 现状 | 处理 |
| --- | --- | --- |
| 应用身份不一致 | 开发版 userData 为 `%APPDATA%\@agent-desktop\desktop`，打包版为 `%APPDATA%\McuStudio Harness`；未调用 `app.setName` | Phase 2 统一 `app.setName`、`productName` 和显式 profile 路径 |
| workspaceId 重复公式 | `local-workspaces.ts` 与 `coding-service.ts` 各写一遍；`project-window-registry.ts` 又有一套 | Phase 1 收口旧公式，realpath 只做比较；Phase 2 切换规范 ID 并迁移 |
| 全平台小写 | `canonicalProjectKey` 在 Linux/macOS 也 `toLowerCase()` | Phase 1 只在 Windows 折叠大小写 |
| UNC/长路径前缀 | 只去掉 `\\?\`，未处理 `\\?\UNC\` | Phase 1 统一规范化 |
| 状态目录硬编码 | `coding-service`、`service`、`coding-session-catalog`、`coding-session-queries`、`session-start`、`session-export`、`mcp-settings` | Phase 3 全部改为 stateRoot |
| 子智能体边界绑定工作区 | `runtime-pi/subagents/paths.ts` 要求 `agentDir` 在 workspace 内 | Phase 3 改为以 stateRoot 为边界 |
| 查询/导出边界绑定工作区 | `coding-session-queries` 的 `ensureWorkspacePath`、`session-export.ts` | Phase 3 改为 state 边界 |
| Pi 资源目录与状态目录混用 | `openHostSession.agentDir` 同时当资源根和会话根，`~/.pi/agent/skills` 实际未加载 | Phase 3 拆 `resourceAgentDir` 与 `stateRoot` |
| 词法边界检查 | `insideWorkspace`、`insideRoot` 只做 `path.relative`，junction 可绕过 | Phase 1 改成 realpath-aware helper |
| 环境变量路径未统一 | `MCU_READ_ONLY_ROOTS`、`MCU_MCP_CONFIG`、`MCU_PI_AGENT_DIR` 等未要求绝对路径 | Phase 1 统一校验 |
| 默认工作区可能为 cwd | 打包版从开始菜单启动时 `process.cwd()` 可能是安装目录 | Phase 1 改 Documents 默认；开发测试显式给路径 |
| Electron 草稿被当缓存 | DSH 草稿/会话选择在 `persist:dsh-local` 的 localStorage/Partitions；`main.ts:71` 在模块初始化就调用 `getPath` | Phase 2 在任何 `getPath` 前设置应用名/profile，并只迁移这些用户数据目录 |
| 脚本和测试硬编码 | CDP、skills-eval、subagent 评估、e2e 直接拼 `.mcu-desktop` | Phase 2/3 改为 `MCUSTUDIO_HOME`/`MCU_STATE_ROOT` |
| 打包命名不一致 | `artifactName` 仍是 `Agent-Desktop-Setup-*` | Phase 2 改为产品名 |
| 旧数据迁移未定义 | 旧 userData、旧 `.mcu-desktop`、旧 workspaceId 无统一规则 | Phase 2/3 增加迁移、标记和回退 |

## 6. 共享契约

### 6.1 Workspace identity

新增 `packages/agent-host/src/workspace-identity.ts`，通过包导出 `@agent-desktop/agent-host/workspace-identity`；Main 和 Host 都只能从这里取工程身份。

三个概念必须分开：

- `canonicalWorkspaceRoot(root)`：用于同路径判断、窗口去重和安全边界。空值和 NUL 拒绝；只把纯空白视为空，保留合法首尾空格，不裁剪路径原文；入口先 `resolve`，因此内部比较允许已被解析的相对路径，环境变量和设置入口仍必须通过 `assertAbsolutePath`；存在时 `realpathSync.native`，不存在时回退词法绝对路径；去掉 `\\?\` / `\\?\UNC\`；只把平台真实分隔符当作尾分隔符，POSIX 的尾随反斜杠是合法文件名字符；Windows 折叠大小写，macOS/Linux 保留真实大小写。
- `workspaceLegacyId(root)`：旧公式 `workspace-<sha256(win32 ? resolve(root).toLowerCase() : resolve(root))>`，Phase 1 的唯一持久化 ID。
- `workspaceCanonicalId(root)`：`workspace-<sha256(canonicalWorkspaceRoot(root))>`，Phase 2 启用。

`workspaceIdForRoot(root)` 表示当前持久化语义：Phase 1 返回 `workspaceLegacyId`，Phase 2 返回 `workspaceCanonicalId`。Phase 1 不允许任何权限、信任、session-state、知识绑定或凭据消费者直接调用 canonical ID。

`sameWorkspace(a, b)` 只比较 canonical 路径，替代所有 `toLowerCase()` 字符串比较；它不写入 `workspaces.json`，也不改变已保存路径。

Phase 1 保持 `LocalWorkspaces` 的现有路径存储语义：`picked` 的 realpath 行为不变，`row` 仍按 `resolve` 计算旧 ID；canonical 路径只按需派生用于窗口和比较。Phase 2 才把 `workspaceId` 持久化到 `workspaces.json`，并通过 Host 启动参数传入；Host 只校验和消费，不自行改写持久化 ID。Phase 2 同时保留旧 ID 别名读取。

### 6.2 Path safety

新增 realpath-aware 的边界 helper：

- `isPathInside(parent, candidate)`：先解析存在的最近祖先，再比较 realpath；不跟随符号链接/junction 越界。
- 无法确认时失败关闭：权限错误、损坏链接、跨过非目录等检查错误一律抛出，不用 `false` 冒充“在外部”；调用方把未知按“在工作区内”或拒绝授权处理。
- `optionalAbsolutePath(name, value)` / `assertAbsolutePath(name, value)`：环境变量和设置中的路径只接受绝对路径；只把纯空白视为空，不裁剪合法首尾空格。Main 的 MCP/知识覆盖路径与 Host 必须复用同一解析，避免尾随空格导致读写不同文件。
- `assertOutsideWorkspace(workspaceRoot, candidate, label)`：用户级目录、知识资产、Agent 资源和请求证据密钥不得落在工作区内；检查错误转换为“无法验证”拒绝。
- 所有错误带变量名和路径，避免静默回退。

### 6.3 App paths

Main 新增 `apps/desktop/src/app-paths.ts`，集中返回：

- `home`：`MCUSTUDIO_HOME` 或 `~/.mcustudio-harness`。
- `electronProfile`：`app.getPath('appData')/McuStudio Harness`。
- `workspaces`、`knowledge`、`downloads`、`cache`、`logs`、`drafts`、`credentials`、`backups`。
- `agentHome`：`MCU_PI_AGENT_DIR`、`PI_AGENT_DIR` 或 `~/.pi/agent`。
- `stateRootFor(workspaceId)`：`<home>/workspaces/<workspaceId>`。
- `legacyStateRootFor(workspaceRoot)`：`<workspaceRoot>/.mcu-desktop`。

Phase 2 的启动顺序必须在模块初始化阶段锁定，因为 `main.ts:71` 在 `app.whenReady()` 之前就调用 `app.getPath('userData')` 创建诊断目录：

1. 模块顶部调用 `app.setName('McuStudio Harness')`；此时不要先调用任何 `app.getPath`。
2. 创建 `%APPDATA%\McuStudio Harness`；再调用 `app.setPath('userData', profile)`。
3. 之后才初始化 `diagnosticDirectory`、单实例锁和其余 `getPath` 调用。
4. 不依赖 `productName` 自动推导路径；`productName` 只保证安装包显示名一致。
5. `sessionData` 继续跟随 userData，DSH 草稿和 localStorage 不进入 home。

## 7. Phase 1：路径身份基础

Phase 1 只统一路径计算、边界和默认值，不改数据位置、不改 app.name、不切换持久化 workspaceId。

### 7.1 任务

1. 新增 `workspace-identity.ts`，Phase 1 以 `workspaceLegacyId` 收口现有 ID；新增 `canonicalWorkspaceRoot`、`sameWorkspace`、`canonicalProjectKey`，但 canonical ID 不参与持久化。
2. `local-workspaces.ts`、`coding-service.ts`、`project-window-registry.ts` 改用共享 helper；`LocalWorkspaces` 不改变已保存路径的形态。
3. `main.ts` 的 `projectIdForRoot`、`rememberProjectRoot`、`loadProjectRoots`、工程比较、窗口比较改用规范路径；`projectId` 只用于当前进程的窗口/退出清单，不写入用户授权。
4. 新增 path safety helper，替换 `coding-service.insideWorkspace`、`knowledge/settings.insideRoot`、`mcp-trust.outsideWorkspace`、`preferences` 和 `knowledge-resources` 中的词法检查。
5. Main 和 Host 统一校验环境变量路径：`MCU_WORKSPACE_ROOT`、`MCU_PREFERENCE_DIR`、`MCU_PI_AGENT_DIR`、`MCU_MCP_CONFIG`、`MCU_KNOWLEDGE_ROOT`、`MCU_READ_ONLY_ROOTS`、`MCU_CONTRACT_PATH` 的绝对性。工程外约束先覆盖已有语义的 preference 授权、知识宿主、MCP 信任和证据密钥；`MCU_PI_AGENT_DIR` 与知识资产根的工程外约束在 Phase 3 资源拆分时一起收紧。
6. 打包版没有显式工程时使用 `app.getPath('documents')/McuStudio Harness`，不再使用 `process.cwd()`；开发测试保留 cwd 但记录诊断。
7. 增加“重启兼容”测试：用保存的 `workspaces.json`、junction/符号链接路径和旧 ID 记录启动，确认 `workspaceId`、权限授权、MCP 信任、session-state 和知识绑定仍命中。覆盖真实路径与别名之间的切换，以及 Host 重开后的知识绑定。
8. 工作区切换按持久化 workspaceId 决定是否替换 Host；canonical key 只用于窗口复用。别名与真实路径 canonical 相同但旧 ID 不同时必须切 Host，否则 Renderer 会等待永远不会出现的目标 ID。
9. 为 `workspace-identity` 和 path safety 增加单元测试；更新受影响的窗口、权限、知识测试。

### 7.2 文件

| 文件 | 变更 |
| --- | --- |
| `packages/agent-host/src/workspace-identity.ts` | 新增规范路径、同路径判断、Phase 1 workspaceId 入口 |
| `packages/agent-host/src/path-safety.ts` | 新增 realpath 边界与绝对路径校验 |
| `packages/agent-host/package.json` | 导出 `./workspace-identity`、`./path-safety` |
| `apps/desktop/src/local-workspaces.ts` | 改用共享 helper，保留现有公开 API |
| `apps/desktop/src/project-window-registry.ts` | 修全平台小写和 UNC；改用 helper |
| `apps/desktop/src/main.ts` | 工程比较、projectRoots、默认 workspace、环境变量校验 |
| `apps/agent-host/src/coding-service.ts` | workspaceId 与 `insideWorkspace` 改用 helper |
| `apps/agent-host/src/knowledge/settings.ts` | 边界检查改用 helper |
| `apps/agent-host/src/mcp-trust.ts`、`preferences.ts` | 边界检查改用 helper |
| `apps/desktop/src/knowledge-resources.ts` | 安装目录边界改用 helper |

### 7.3 测试

- `packages/agent-host/tests/workspace-identity.test.ts`：普通路径、尾斜杠、大小写、junction/symlink、UNC、`\\?\`、非 ASCII、空格、不存在路径；断言 `workspaceLegacyId` 与旧公式一致、`sameWorkspace` 对别名成立、canonical ID 不被持久化消费者使用。
- `packages/agent-host/tests/path-safety.test.ts`：工程内/外、symlink 越界、相对路径、NUL、跨过非目录、损坏链接；检查错误必须抛出，不能当作外部路径。
- `packages/agent-host/tests/workspace-identity.test.ts`：非 Windows 上 `/work/project` 与 `/work/project ` 必须保持不同规范路径和不同旧 ID。
- `apps/desktop/tests/local-workspaces.test.ts`、`project-window-registry.test.ts`：同一工程不同写法窗口只登记一次，但已保存路径的旧 ID 不变。
- 重启兼容测试：构造 junction/symlink 别名、保存的 `workspaces.json`、旧权限/信任/session-state，重新实例化 Main/Host，确认 ID 和记录仍匹配。`workspace-state-restart.test.ts` 覆盖。
- 失败关闭测试：ACL/损坏链接/非目录无法检查时，MCP 信任和用户目录授权拒绝而不是放行。
- `apps/agent-host/tests/coding-*`：现有 workspaceId、权限、知识、MCP 测试保持通过。
- `apps/desktop/tests/session-start.test.ts`：路径比较不回归。

### 7.4 验收

- 同一工程经大小写、尾斜杠、junction 打开时窗口登记不重复。
- 所有已保存工作区在重启后保持 Phase 1 旧 workspaceId，包括 junction、符号链接和大小写别名；权限授权、MCP 信任、session-state、知识绑定仍关联原记录。
- 真实路径与别名之间切换时，Host 按持久化 ID 替换；窗口按 canonical key 复用，Renderer 不会等待错误 ID。
- canonical 路径只参与比较/窗口/边界，不写回 `workspaces.json`，不改变任何持久化 ID。
- 安装目录知识资源路径无法核验时拒绝注入并给出诊断，不改用 unchecked 的“内部”结果；MCP/知识覆盖路径在 Main 与 Host 解析结果一致。
- 相对路径、工程内的用户级目录、symlink 越界被明确拒绝。
- 打包版默认工作区不再依赖 `process.cwd()`。
- `pnpm lint`、`pnpm typecheck`、`pnpm test` 和相关定向测试通过。

## 8. Phase 2：应用数据根

- `app.setName('McuStudio Harness')`、`productName`、显式 `userData` 路径；严格按 §6.3 顺序在 `main.ts:71` 之前完成。开发版旧 profile 只复制 `Partitions`、`Local Storage`、`Session Storage`、Chromium `Preferences`，不复制 Cache/Code Cache/GPUCache。
- 引入 `MCUSTUDIO_HOME`，默认 `~/.mcustudio-harness`；`app-paths.ts` 成为 Main 唯一路径来源。home 的 `drafts/` 只放产品级 MCU evidence 草稿，不接管 DSH localStorage。
- 迁移 `preferences.json`、`workspaces.json`、`session-state.json`、`permission-grants.json`、`mcp-trust.json`、`project-resource-grants.json`、`settings-document.json`、`knowledge/`、`drafts/`、`credentials/`、`logs/`、`embeddedskills/tools.json`、`.request-evidence-key`。
- `MCU_PREFERENCE_DIR` 指向 home；知识资产根与引用存储使用同一个 home/knowledge。
- `workspaces.json` 增加持久化 `workspaceId`：新行写 canonical ID；旧行先用旧公式定位旧记录，再迁移并写入 canonical ID。启动时优先使用已保存 ID，不再每次从路径重算；Host 启动参数携带该 ID，Host 校验后使用，不自行生成。
- 切换规范 workspaceId，提供旧 ID 别名读取；迁移权限、信任、session-state、知识绑定和凭据文件名。迁移完成前，旧 ID 和 canonical ID 的读取都必须可用。
- 旧 `%APPDATA%` 和旧 home 只复制不删除；按 §11 的 staging + 完成标记执行。
- 增加迁移单元测试、重启兼容测试和回退快照测试。

## 9. Phase 3：工作区状态

- `MCU_STATE_ROOT` 或 `<home>/workspaces/<workspaceId>`；Host 所有状态写入 stateRoot。
- `coding-session-catalog`、`coding-session-queries`、`session-start`、`session-export`、`mcp-settings` 改用 stateRoot。
- 子智能体目录以 stateRoot 为边界；查询、导出、删除用 state 边界校验。
- 拆 `resourceAgentDir`（`~/.pi/agent`）和 `stateRoot`：资源加载、全局 Skill/AGENTS/prompts 只读 Pi home；会话、事件、提交、快照、子智能体 delegation 和 compaction 设置写 stateRoot。
- Pi 全局目录是只读资源：Host 不得因会话启动、压缩或任务设置写 `~/.pi/agent/settings.json`、`skills/` 或 `AGENTS.md`；`SettingsManager` 使用 stateRoot 或 in-memory 配置，设置页的凭据/models 写入仍走显式用户操作。增加“会话启动后全局 Pi 目录内容和 mtime 不变”的测试。
- MCP 默认路径为 `<stateRoot>/mcp.json`；`MCU_MCP_CONFIG` 是绝对路径单文件覆盖，对所有工作区生效，Main 和 Host 必须解析出同一路径。设置页在 override 生效时明确显示“由环境变量覆盖”，不再按工作区写文件；MCP 信任仍留在 `home/mcp-trust.json`。
- 旧 `<workspace>/.mcu-desktop` 首次打开复制到 stateRoot，保留原目录；legacy `mcp.json` 随迁，若 `MCU_MCP_CONFIG` 已设置则不复制到 override 文件。
- 更新 CDP、skills-eval、subagent 评估、e2e 辅助使用临时 `MCUSTUDIO_HOME`/`MCU_STATE_ROOT`。

## 10. Phase 4：设置与收尾

- 设置页增加“数据与存储”：根目录、打开文件夹、分类占用、清理缓存、删除工作区数据、导出/导入、重置应用数据。
- 清理缓存只动可重建目录，不动 `Partitions`、`Local Storage`、会话、知识库。
- 更新 `docs/development.md`、`docs/security.md`、`docs/subsystems/*`、`docs/testing.md` 和 e2e README。
- 保留 `.mcu-desktop` 保护路径和 git 排除至少一个版本，确认迁移完成后移除。

## 11. 迁移与回滚

- 迁移只复制，不删除源目录；新路径已存在时不覆盖。
- 每个迁移单元先写入同目录的 staging 目录或临时文件，完整复制并校验（文件数、大小、关键 JSON 解析）后再 rename 到最终位置。
- 目录型迁移先把 `migration.json` 写进 staging 目录，再整体 rename 到最终目录；标记和内容一次发布，不存在“目标已 rename、标记还没写”的窗口。
- 多文件型迁移先写同目录 `migration.json` journal，状态为 `staging`，记录 schema 版本、来源、目标清单、时间和校验摘要；再逐文件暂存/rename，全部校验成功后原子更新为 `complete`。进程在任意步骤退出时，下次启动看到 `staging` 可校验并续跑，不按“无标记冲突”处理。
- 没有 staging journal、目标却已存在时失败关闭并记录诊断，不把新旧内容静默混合；目标已有 `complete` 标记时跳过，已有 `staging` 标记时先校验/重试。
- 标记包含 schema 版本、来源、时间、条目/文件数和校验摘要；部分失败保留 staging，重试不覆盖已完成目标。
- 旧 workspaceId 通过已保存的工程路径和旧公式重算，迁移权限、信任、session-state、知识绑定和凭据文件名；无法映射的记录保留。
- 旧 `.mcu-desktop` 整体复制到新 stateRoot，保留原目录；新目录缺失时才回退读取旧目录。
- `safeStorage` 凭据复制后校验能否解密；失败只提示重新输入。
- 回退语义：旧应用数据文件（userData 中的 `preferences.json`、`workspaces.json`、权限/信任等）和旧 `.mcu-desktop` 是“迁移时快照”，不是持续同步的副本；Electron profile 不迁移，继续在 `%APPDATA%` 使用。迁移后写入新目录的会话、事件、授权和知识绑定不会自动回到旧目录；直接删除新目录只恢复快照，会丢失迁移后变更。需要保留新数据时先导出；显式反向迁移工具可在 Phase 4 提供，自动反向迁移不在 Phase 2/3 范围。
- `MCUSTUDIO_HOME` 可指向临时目录做隔离验证；回退不需要删除旧目录。

## 12. 测试矩阵

| 层级 | 覆盖 | 命令 |
| --- | --- | --- |
| 单元 | 路径身份、边界、默认路径、环境变量、别名比较与旧 ID 分离 | `pnpm test -- packages/agent-host/tests apps/desktop/tests` |
| 重启兼容 | 保存的 `workspaces.json`、junction/符号链接、权限/信任/session-state/知识绑定 | 新增重启夹具测试 |
| Host | stateRoot 会话、事件、提交、输出、子智能体、查询、导出；全局 Pi 目录不被写入 | `pnpm test -- apps/agent-host/tests` |
| 迁移 | 旧 userData、旧 `.mcu-desktop`、旧 workspaceId、冲突不覆盖、staging 中断可重试、标记随 staging 发布、rename 与标记之间无窗口 | 新增迁移测试 |
| 文档 | 清单、链接、预算 | `pnpm verify:docs` |
| E2E | 打包版、真实窗口、迁移与回退快照 | 仅在用户明确要求时运行 |

## 13. 风险与审核点

风险：

- Phase 1 若让 realpath 参与持久化 ID，已保存的 junction/符号链接工作区会在重启后换 ID，等于提前执行 Phase 2；必须用重启夹具锁定旧 ID。
- workspaceId 切换会让旧权限、信任、知识绑定和置顶归档失联；必须做别名读取和迁移测试。
- Pi 资源目录与状态目录拆分会影响子智能体、全局 Skill、AGENTS 和测试；如果 Host 写入 `~/.pi/agent/settings.json`，会污染用户 Pi 全局配置。
- Electron profile 迁移误删 localStorage/Partitions 会丢 DSH 草稿；只复制必需目录，home 的 `drafts/` 不接管 renderer localStorage。
- 旧 `.mcu-desktop` 可能很大；迁移要可诊断，staging 中断可重试，不能阻塞启动。
- 回退只能回到迁移时快照；迁移后新数据不会自动回到旧目录，必须导出或显式反向迁移。
- Windows 长路径、UNC、junction、OneDrive Documents 和 ACL 需要真实验证。

审核点：

1. Phase 1 是否锁定所有已保存工作区的旧 workspaceId，realpath 只做比较/窗口，不参与持久化 ID。
2. Electron profile 是否继续留在 `%APPDATA%\McuStudio Harness`，且 `app.setName`/`setPath` 在 `main.ts:71` 之前执行。
3. Pi profile 是否继续留在 `~/.pi/agent`，Phase 3 只读资源、不写全局 settings/skills/AGENTS。
4. MCP 默认 stateRoot 是否合适，`MCU_MCP_CONFIG` 单文件覆盖时 Main/Host 是否同源。
5. 迁移是否只复制、staging 校验后写完成标记、可安全重试，回退是否明确为迁移时快照。
6. Phase 2/3 是否保持分开评审，Phase 1 先合。
