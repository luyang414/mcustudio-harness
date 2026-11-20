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

可用环境变量：`MCU_WORKSPACE_ROOT`（初始工程）、`COMMAND_GO_API_KEY`（仅真实模型验收批次需要，缺省则自动 skip）。工程根有 `mcustudio.json` 时默认进入平台工程页；`MCU_PLATFORM_START=1` 可强制平台首窗，`MCU_PLATFORM_START=0` 强制通用 Coding 首窗。从 DSH 会话开始的老用例在 `inheritedEnv()` 中固定 `MCU_PLATFORM_START=0`，避免改变各用例的首窗假设。失败时会保留 trace 与截图在系统临时目录 `mcu-playwright-<pid>/`（`npx playwright show-trace <trace.zip>`）。

## MCU 构建切片（真实模型 + 真实 GCC）

`mcu-build.spec.ts` 走本切片的产品路径：启动真实应用（本地 DSH 页面、真实模型），通过 `localDshHost.openBuildWindow()` 打开构建记录窗，提交后在页面上确认实际计划，再由操作 Host 执行真实 GCC。它验证「确认前不派发」「计划事实与范围可见」「只有成功终态提供可用 HEX」；成功路径要求 `ended + succeeded`、`evidenceGaps` 为空、HEX 指纹与 D-04 基线一致，退化回「产物未确认」时用例失败。同一 spec 还覆盖：配置修订变化后的阻塞与重提；页面停止与非零退出；监测事件溢出只给「产物未确认」；失败构建不继承上一轮可用 HEX；同工程 A/B 两会话的排队、待确认后重提替代（旧项显示「已被新提交替代」）以及跨会话按原 `operationId` 查回；关闭应用后以同一 profile、同一工程路径重启仍按原 `operationId` 与同一工程身份读回历史；会话内「构建」入口提交后在发起会话打开详情面板并显示结果卡，「查看详情」按同一 `operationId` 复用右侧/主区面板，关闭后恢复焦点和滚动（1440/1024、A/B 会话与关窗主页找回）；独立「工程概览」窗口与通用 Coding 会话/旧首页并存；平台工程页作为启动页、平台首页、原生「应用／编辑」菜单、从平台进入通用 Coding 与工程概览、工程资料页、SDK/Pack 页内声明登记（只保存在当前页面）、页内硬件目标核对（只保存在当前页面）、从平台构建与设备页提交构建并进入构建记录确认；顺序切换另一目录的工程副本再切回（副本列表为空、旧计划与授权不能跨工程使用、副本重新登记并成功构建、原工程历史与待确认摘要保持不变）；运行中强制结束操作 Host（按 `koffi.node` 识别唯一的 Node utility 进程）后页面报不可用，重启恢复为 `result_unknown`/`release_pending` 并保留部分日志、不重放。`mcu-build-crash.spec.ts` 用持续运行的配方强制结束 Electron 主进程（`taskkill /F` 只杀主进程），验证执行子进程收敛、重启后同一操作保持 `result_unknown` 与 `release_pending`、不自动重放。

DSH 的「新会话」按钮在**空会话**上会复用当前会话（transport 的 `session/create` 短路），因此两个会话的用例用 `localDshHost.codingAction({ kind: 'createSession', context })` 创建并切换到真实的新 `sessionId`，再据此断言提交归属与排队。

```powershell
$env:MCU_D04_SDK = 'D:/Data/Puya/PY32F072/sdk/PY32F072_Firmware_V1.1.4'
$env:MCU_D04_MAKE = "$env:USERPROFILE/.eide/bin/builder/msys/bin/make.exe"
$env:MCU_D04_GCC = "$env:USERPROFILE/.eide/tools/gcc_arm/bin"
$env:MCU_D04_MODEL_PROVIDER = 'commandcode'      # 可选，默认值
$env:MCU_D04_MODEL_ID = 'deepseek/deepseek-v4.1-flash'
pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts apps/desktop/e2e/mcu-build.spec.ts
```

该用例把 SDK 根登记为外部监测根（`MCU_BUILD_EXTERNAL_ROOTS`），并把可执行文件与命令固定为登记快照，不经过 renderer 参数。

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
- **测什么**：真实 Command Go DeepSeek 修复实际工作区路径缺陷并独立复核。
- **前提**：设置 `COMMAND_GO_API_KEY`；未设置时该 spec 自动 skip。
- **spec**：`dsh-coding-live.spec.ts`
- **命令**：
  ```powershell
  $env:COMMAND_GO_API_KEY = '<your key>'
  pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts --grep "Command Go DeepSeek" apps/desktop/e2e/dsh-coding-live.spec.ts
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
pnpm test:cdp:full      # 设置/提供方页、权限三档、模型=command-go v4.1-flash、会话历史
pnpm test:cdp:advanced  # 命令审批：批准→真实执行 exit0、拒绝→不执行
pnpm test:cdp:more      # 斜杠命令菜单、/compact 历史短时明确提示、附件入口、工作区列表
pnpm test:cdp:queue-ui  # 长任务运行中展开排队条，真实点击删除按钮并验证队列变化
pnpm test:cdp:settings  # 设置分区：通知、模型设置（可见性/上下文）、会话、终端、环境、MCP 服务器、Prompt 模板
node scripts/cdp-read-image.mjs  # read_image：DeepSeek V4.1 Flash 读取工作区 PNG，核对工具结果与 DSH 图片卡
node scripts/cdp-background-jobs.mjs  # 后台命令：exec_command run_in_background + job_output 真实模型链路
pnpm test:cdp:all       # 依次跑上面七套
```
公共连接逻辑在 `scripts/lib/cdp-driver.mjs`（`launchApp` 起 Electron+CDP、`view` 读快照、`waitReady`、`sendMessage`）。所有脚本统一用**真实** Command Code Go 模型 `deepseek/deepseek-v4.1-flash`（`TEST_MODEL`，经进程环境 `MCU_MODEL_*` 覆盖，凭据读 `~/.pi/agent/auth.json`，不改工作区配置）。新增功能照此加断言即可，无需 Playwright、也无需人工点击。注意：此路径接**本机真实模型**（有网络与费用），适合 UI/状态/链路验证；依赖可控 provider 的确定性回归仍用 `dsh-*.spec.ts` 在正常终端跑。
