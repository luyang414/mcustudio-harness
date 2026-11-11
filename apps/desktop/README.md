# @agent-desktop/desktop

Electron 最小壳：审批台、验证结果、隔离状态。渲染进程无 Node/FS 权限。

## 运行

```sh
pnpm --filter @agent-desktop/desktop start
```

- 默认演示模式：不产生真实副作用，用于查看 UI。
- 真实工作区：设置 `MCU_WORKSPACE_ROOT` 与 `MCU_CONTRACT_PATH`（chat 模式可省略契约）；可选 `MCU_SESSION_ID` / `MCU_RUN_ID` / `MCU_COMMAND_ALLOWLIST` / `MCU_SANDBOX_MODE`。
- 会话模式：`MCU_SESSION_MODE=task|chat`（默认 task）。UI 右上角可切换并「新会话」，切换会结束当前会话后按新模式重开（运行中不可切）。
- 会话文件按 `sessionId` 哈希落到 `.mcu-desktop/agent/sessions/<hash>.jsonl`；不同 Session 不会共享对话历史。
- 模型会话（真实模式必需，缺省时 UI 显示「会话 未启动」）：
  - `MCU_MODEL_PROVIDER` + `MCU_MODEL_ID`（必填，须成对出现）
  - `MCU_MODEL_BASE_URL`（必填：自定义 provider 由宿主注册）、`MCU_MODEL_API_KEY`、`MCU_MODEL_NAME`
  - `MCU_MODEL_API`（默认 `anthropic-messages`）
  - `MCU_MODEL_CONTEXT_WINDOW` / `MCU_MODEL_MAX_TOKENS`（可选上限）
  - `MCU_MODEL_PRICE_INPUT` / `MCU_MODEL_PRICE_OUTPUT` / `MCU_MODEL_PRICE_CACHE_READ` / `MCU_MODEL_PRICE_CACHE_WRITE`（USD / 百万 token，四项必须成对；不配表示成本未知，带 `maxCost` 的契约会拒绝装配）
  - `MCU_TASK_PROMPT`：装配完成后自动发送的首个任务指令
- MCP：`MCU_MCP_CONFIG` 指向 MCP 配置文件（`servers[]`，服务器须 `trusted: true` 才会启动）。
- 每次提交都是一个新 Run（新 runId，沿用同一 Session 的 transcript）；上一轮未结束的任务会先收敛为 cancelled。
- 人工验收：契约 `humanGate: true` 且 Verifier `passed` 时，界面出现「人工验收」卡片（确认通过 → `done`，拒绝 → `failed`）；此阶段「停止」收敛为 `cancelled`。
- 退出：`before-quit` 与窗口 `close` 都会先做任务查询；仍有 running / awaiting_* 的 Run 时弹窗确认，确认后才释放会话并退出（无任务或窗口已销毁时直接放行）。
- 冒烟：`MCU_DESKTOP_SMOKE=1` 启动后截图并自动退出（截图路径 `MCU_SMOKE_SCREENSHOT`）。

## 安全边界

- `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`。
- 只暴露 `snapshot` / `decide` / `human` / `prompt` / `abort` / `switchMode` / `mode` / `onUpdate`；主进程再次校验参数与长度。
- 单实例锁；禁止新窗口与页面导航。

## 已知限制

- 输入有两个入口：界面「任务 / 对话」卡片（`desktop:prompt` / `desktop:abort` IPC，含「停止」）与 `MCU_TASK_PROMPT`；会话未就绪时发送会被拒绝并提示。
- 会话模式切换会重开会话（不保留当前 Run）；有活跃任务时必须先停止。
- 模型配置只读环境变量，没有设置界面；`.cmd` 包装器（`npx`）不能作为 MCP 命令。
- MCP 服务器进程不在 ACL 沙箱内（见 `docs/security.md`）。
