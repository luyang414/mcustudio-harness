# 桌面 E2E 测试手册（CDP / Playwright）

本目录用 Playwright 的 Electron 驱动（CDP）启动**真实 Electron + utilityProcess Host + 可控 Pi provider**，在真实窗口里自动操作并断言。可控 provider 只替换外部模型网络，会话、工具、磁盘、权限、退出码、PTY 全部真实执行。

本地执行遵守根 [AGENTS.md](../../../AGENTS.md#路径与检查)：仅在用户明确要求桌面测试后使用本手册，普通开发默认运行相关单元测试，不自动运行本目录用例或改用 CDP / 桌面冒烟。

## 运行前提

- **必须在带交互图形桌面的 Windows 会话运行**（Windows runner / 本机桌面）。无图形会话或设置 `ELECTRON_RUN_AS_NODE=1` 会让 `electron.launch()` 起不了窗，表现为 `firstWindow` 超时。
- 先构建产物：
  ```powershell
  cd D:\WorkSpace\mcu\mcustudio-harness
  pnpm install
  pnpm build
  pnpm desktop:dsh:build
  ```
- 清掉可能被继承的 Electron-as-Node 变量：
  ```powershell
  $env:ELECTRON_RUN_AS_NODE = $null
  ```
- 跑单个 spec：
  ```powershell
  pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts apps/desktop/e2e/<name>.spec.ts
  ```
- 跑多批（按 `--grep` 或列多个文件）：见下方「分批」。

默认从 DSH 工作区启动。可用环境变量包括 `MCU_WORKSPACE_ROOT`（初始工程）；真实模型批次从 `~/.pi/agent/auth.json` 读取 `opencode-go` 凭据，缺失则跳过。失败时会在系统临时目录 `mcu-playwright-<pid>/` 保留 trace 与截图，通过 `npx playwright show-trace <trace.zip>` 查看。

## MCU 构建切片（真实模型 + 真实 GCC）

`mcu-build.spec.ts` 使用 DSH 的工程与构建页签检查工程资料、构建确认、同工程历史查询和退出核对。会话内构建验证 1440 与 1024 宽度下的确认、产物、同一操作号、焦点和滚动恢复，真实 GCC 成功路径要求 `ended + succeeded`、空的 `evidenceGaps` 和 D-04 基线 HEX 指纹。构建详情也用于验证修订失效、排队和重提、非零退出、停止、监测溢出、跨工程隔离与恢复。`mcu-build-crash.spec.ts` 强制结束 Electron 主进程，验证执行子进程收敛，重启后同一操作保持 `result_unknown` 和 `release_pending`。

DSH 的「新会话」按钮在**空会话**上会复用当前会话（transport 的 `session/create` 短路），因此两个会话的用例用 `localDshHost.codingAction({ kind: 'createSession', context })` 创建并切换到真实的新 `sessionId`，再据此断言提交归属与排队。

```powershell
$env:MCU_D04_SDK = 'D:/Data/Puya/PY32F072/sdk/PY32F072_Firmware_V1.1.4'
$env:MCU_D04_MAKE = "$env:USERPROFILE/.eide/bin/builder/msys/bin/make.exe"
$env:MCU_D04_GCC = "$env:USERPROFILE/.eide/tools/gcc_arm/bin"
$env:MCU_D04_MODEL_PROVIDER = 'opencode-go'      # 可选，默认值
$env:MCU_D04_MODEL_ID = 'deepseek/deepseek-v4.1-flash'
pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts apps/desktop/e2e/mcu-build.spec.ts
```

该用例把 SDK 根登记为外部监测根（`MCU_BUILD_EXTERNAL_ROOTS`），并把可执行文件与命令固定为登记快照，不经过 renderer 参数。单窗口用例在同一 DSH 会话切换「对话」「工程」「构建」，核对知识库返回焦点和退出核对期间的窗口数量。

桌面「构建」页签有独立的操作记录和验收用例。Agent 会话的编译走 [embeddedskills](../../agent-host/resources/embeddedskills/workflow/references/session-build.md)，构建页执行的操作可在同一会话按操作编号查询。

## PY32F072E 知识包

`mcu-knowledge-import.spec.ts` 从「工程 → 浏览知识库」验证取消导入、导入、重复导入和同一用户数据目录重启后的手册与 SDK 检索。运行前在 `MCU_F072E_E2E_PACKAGE` 指定已生成的系列包目录。额外设置 `MCU_F072E_E2E_ENTRY` 并备好本地 `opencode-go` 凭据可一并验证工程知识绑定和会话工具调用。

## 分批（建议按此顺序逐批跑，先快后慢）

### 第 1 批：壳体与品牌（快，无需复杂交互）
- **测什么**：多语言设置页使用本地品牌、无会话日志上传；空会话/1M 会话的上下文仪表与明细、切会话不残留。
- **spec**：
  - `dsh-branding.spec.ts`
  - `dsh-context-meter.spec.ts`
- **命令**：
  ```powershell
  pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts apps/desktop/e2e/dsh-branding.spec.ts apps/desktop/e2e/dsh-context-meter.spec.ts
  ```
- **预期**：全绿。重点看八语言品牌无 `DSH/DeepSeek` 泄漏、上下文总量与三项估算明细正确。

### 第 2 批：会话基础（发送 / 停止 / 切换 / 历史）
- **测什么**：原版 DSH 入口经隔离 Host 收发、停止、切换、恢复会话；首条消息自动命名、手动改名、权限菜单与小窗口；任务清单面板与真实状态；冷启动与跨工程历史顺序与真实时间。
- **spec**：
  - `dsh-desktop-ui.spec.ts`
  - `dsh-session-chrome.spec.ts`
  - `dsh-session-menu.spec.ts`
  - `dsh-todos.spec.ts`
  - `dsh-workspace-history.spec.ts`
- **命令**：
  ```powershell
  pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts apps/desktop/e2e/dsh-desktop-ui.spec.ts apps/desktop/e2e/dsh-session-chrome.spec.ts apps/desktop/e2e/dsh-session-menu.spec.ts apps/desktop/e2e/dsh-todos.spec.ts apps/desktop/e2e/dsh-workspace-history.spec.ts
  ```

### 第 3 批：运行中交互（排队 / 引导 / 权限 / 轨迹）
- **测什么**：运行中发送队列条可见、删除/插话真实生效；回复中切换完全权限、steer 先于 follow-up 进入真实 Pi、提交回显清理、时间线区间重载一致。
- **spec**：
  - `dsh-queue-dock.spec.ts`
  - `dsh-running-conversation.spec.ts`
- **命令**：
  ```powershell
  pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts apps/desktop/e2e/dsh-queue-dock.spec.ts apps/desktop/e2e/dsh-running-conversation.spec.ts
  ```
- **预期**：队列条在被删消息不进入历史、插话先于跟进送达；steer 先于 follow-up。

### 第 4 批：审批 / Diff / 生命周期
- **测什么**：真实命令确认展示失败与 Diff、再运行通过并核对磁盘；CSP 与错误工作区；键盘审批语义；重开恢复暂停目标、Host 退出/渲染崩溃保主窗口。
- **spec**：
  - `dsh-desktop-ui.spec.ts`（含审批/Diff 用例，已在第 2 批，可复用）
  - `dsh-alignment-controls.spec.ts`
  - `dsh-lifecycle.spec.ts`
- **命令**：
  ```powershell
  pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts apps/desktop/e2e/dsh-alignment-controls.spec.ts apps/desktop/e2e/dsh-lifecycle.spec.ts
  ```

### 第 5 批：目标 / 计划 / 附件 / 上下文压缩
- **测什么**：目标运行中暂停/编辑/恢复并实际写盘；加号菜单目标/计划/权限/模型/日志；附件文本与图片交 Pi、模型不接受图片时不静默发送；文件/选区引用进入 Pi；上下文仪表与 `/compact`。
- **spec**：
  - `dsh-composer-capabilities.spec.ts`
  - `dsh-desktop-ui.spec.ts`（附件与 /compact 用例）
- **命令**：
  ```powershell
  pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts apps/desktop/e2e/dsh-composer-capabilities.spec.ts
  ```

### 第 6 批：终端
- **测什么**：原版终端真实 PTY、重载保留进程与屏幕、关闭后停止进程。
- **spec**：`dsh-terminal.spec.ts`
- **命令**：
  ```powershell
  pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts apps/desktop/e2e/dsh-terminal.spec.ts
  ```

### 第 7 批：真实模型验收（需要密钥，可跳过）
- **测什么**：真实 OpenCode Go `deepseek-v4.1-flash`（`high` 推理）双技术栈受控缺陷与跨文件功能、修复实际工作区路径缺陷并独立复核。
- **前提**：`~/.pi/agent/auth.json` 中有 `opencode-go` 凭据；缺失时该 spec 自动 skip。密钥不会被打印、写入临时 profile 或证据。
- **spec**：`dsh-coding-live.spec.ts`
- **命令**：
  ```powershell
  pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts --grep "OpenCode Go DeepSeek" apps/desktop/e2e/dsh-coding-live.spec.ts
  ```

### 第 8 批：Windows 安装包（独立门禁）
- **测什么**：安装后默认打开 DSH、保留凭据、运行终端与 Coding、新增工作区不串会话。
- **前提**：先产出 Windows 安装包。
- **spec**：`packaged.spec.ts`（用 `packaged.config.ts`）
- **命令**：
  ```powershell
  pnpm desktop:pack:win
  pnpm test:e2e:packaged
  ```

## 全量运行
```powershell
# 除 packaged / live 外的全部（live 无密钥自动跳过）
pnpm test:e2e
```

## 旧兼容用例（按需）
`coding.spec.ts`、`desktop.spec.ts`、`workspace.spec.ts` 覆盖旧 chat/task/Verifier 兼容链路，仅在改到兼容完成契约时按 `mcu-verifier-change` 需要再跑，不属于日常交付品验收。

## CI
Windows 的 `build` job 会在构建 DSH 后增量跑第 3 批的 `dsh-queue-dock.spec.ts`；Ubuntu 无图形会话自动跳过。其余批次按改动面本地运行。

## 受限环境自测：CDP 直连（不经 Playwright）
某些受限环境（如 AI Agent 沙箱）会阻断 Playwright 与 Electron 子进程之间的 stdio 管道，`electron.launch()` 会挂死。但**标准 CDP over HTTP/WebSocket 仍然可用**：手动起 Electron 加 `--remote-debugging-port`，用 WebSocket 发 CDP 命令（`Runtime.evaluate`）即可驱动真实窗口、读 `window.localDshHost.getView()` 快照、模拟点击/断言。

```powershell
pnpm test:cdp           # 冒烟：node scripts/cdp-smoke.mjs（品牌/composer/模型/设置/上下文）
pnpm test:cdp:explore   # 功能链路：发真实消息跑一轮，验 running→排队/插话→idle→历史→新建
pnpm test:cdp:full      # 设置/提供方页、权限三档、模型=opencode-go/deepseek-v4.1-flash（high）、会话历史
pnpm test:cdp:advanced  # 命令审批：批准→真实执行 exit0、拒绝→不执行
pnpm test:cdp:more      # 斜杠命令菜单、/compact 历史短时明确提示、附件入口、工作区列表
pnpm test:cdp:queue-ui  # 长任务运行中展开排队条，真实点击删除按钮并验证队列变化
pnpm test:cdp:settings  # 设置分区：通知、模型设置（可见性/上下文）、会话、终端、环境、MCP 服务器、Prompt 模板
node scripts/cdp-read-image.mjs  # read_image：DeepSeek V4.1 Flash 读取工作区 PNG，核对工具结果与 DSH 图片卡
node scripts/cdp-background-jobs.mjs  # 后台命令：exec_command run_in_background + job_output 真实模型链路
pnpm test:cdp:all       # 依次跑上面七套
```
公共连接逻辑在 `scripts/lib/cdp-driver.mjs`（`launchApp` 起 Electron+CDP、`view` 读快照、`waitReady`、`sendMessage`）。所有脚本统一用**真实** OpenCode Go 模型 `deepseek-v4.1-flash`（`TEST_MODEL`，经进程环境 `MCU_MODEL_*` 覆盖；临时 profile 的 `preferences.json` 固定 `high` 推理档，凭据读 `~/.pi/agent/auth.json`，不改工作区配置）。新增功能照此加断言即可，无需 Playwright、也无需人工点击。注意：此路径接**本机真实模型**（有网络与费用），适合 UI/状态/链路验证；依赖可控 provider 的确定性回归仍用 `dsh-*.spec.ts` 在正常终端跑。
