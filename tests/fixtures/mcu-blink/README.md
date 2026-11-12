# mcu-blink（批次 1 桌面夹具工程）

这是**桌面执行链**的验收夹具：验证「选择工程 → 提交任务 → 审批写盘 → 审批构建 → 查看构建日志 → Verifier 结论」这条链真的走通。
它**不代表真实 MCU 编译，也不代表实机烧录通过**：`build.mjs` 是一个真实 Node 子进程，只做源码文本检查与控制文件判断，不调用 `arm-none-eabi-gcc`、不生成 ELF。

## 目录

```text
src/main.c              // 两处可改点：delay(100) → delay_ms(100)；第二轮改版本注释行
build.mjs               // 真实子进程；检查源码与 fixtures/ 下的控制文件
tools/noop.mjs          // 无写入，打印固定标记并以 0 退出
fixtures/               // 测试预置的控制文件目录（开关见 fixtures/README.md）
harness.contract.json   // 成功契约
README.md
```

## 绑定的构建命令

契约里唯一的 `kind: 'command'` 项是：

```json
{ "id": "build", "check": { "kind": "command", "commandId": "node build.mjs", "exitCode": 0 } }
```

`commandId` 是 **完整命令键**：`exec_command` 必须以 `command: "node"`、`args: ["build.mjs"]` 调用，
才会同时命中 `WorkspaceObservation.recordCommand` 的 `[command, ...args].join(' ')` 键与 Host 的构建投影。
`id` 只用于展示，不参与选择；多于一条 command 条目时装配直接失败。

**构建按钮不是特权通道**：UI 的「构建」只能对一条 `exec` Proposal 做 `decide`，
执行仍走 `审批票据 → tool.dispatched → 真实 spawn → tool.completed`；否则 Verifier 拿不到 `build` 证据。

## 三条验收约束

1. 写盘只表示改动已应用；构建退出 0 只表示该命令成功；完成只由 Verifier 判定。
2. `workspace-change` 的基线在 Run 组成根建立时扫描，**源码改动必须发生在 Run 内**。
3. 分开呈现文件、构建和验收结果，不得由 renderer 自行推导通过。

## 场景变体

| 场景 | 预置 | 预期 |
|---|---|---|
| A1 正常闭环 | 无 | 写盘 → `node build.mjs` 退出 0 → 日志可见 → Verifier 通过 |
| A4 人工验收 | 契约副本加 `"humanGate": true`，第二轮改 `src/main.c` 的版本注释行 | 两个 Run 都在 Run 内改动并过构建，第二轮进入 `awaiting_human_verification` |
| A5 构建单独失败 | Run 前创建 `fixtures/force-build-failure` | 只有 `build` 未通过，`changed` / `api` 通过，无 `done` |
| A8 Host 崩溃 | Run 前创建 `fixtures/hold-build` | 构建写入 `fixtures/build-started` 后限时等待；测试在 `tool.dispatched` 后终止 Host |
| A10 无关命令 | 执行 `node tools/noop.mjs` | noop 退出 0 且打印 `MCU_BLINK_NOOP_OK`，但不改变构建状态，门禁不通过 |

固定输出标记：`MCU_BLINK_BUILD_OK src/main.c`、`MCU_BLINK_BUILD_FAILED <reason>`、`MCU_BLINK_NOOP_OK`。
测试从已知版本复制独立夹具副本，核对脚本、契约与开关在任务期间未变，并重读 C 源码确认预期改动。
