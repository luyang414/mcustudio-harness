---
name: probe-rs
description: >-
  probe-rs flashing and debugging tool for probe discovery, firmware flashing, reset, memory read/write,
  GDB Server debugging, and RTT log reading. Use when the user mentions probe-rs, cargo-embed, DAP, RTT,
  CMSIS-DAP, ST-Link, J-Link, flashing, chip info, connect under reset, probe selectors, probe-rs gdb, or
  probe-rs attach. For J-Link-only capabilities use the matching probe Skill; for CMSIS-DAP flashing compare
  the other probe Skill; use a serial Skill for serial traffic.
keywords: [probe-rs, cargo-embed, DAP, RTT, CMSIS-DAP, ST-Link, J-Link, 烧录, 芯片信息, under reset, probe-rs gdb, attach]
argument-hint: "[list|info|flash|erase|reset|read-mem|write-mem|attach|run|gdb|rtt] ..."
---

# probe-rs 下载与调试

本 skill 提供 `probe-rs` CLI 的结构化包装，覆盖探针发现、目标信息、烧录、复位、内存读写、one-shot GDB 调试和 RTT 日志读取。

附加或采集故障现场时，用 `read_skill` 读取 `workflow` 的 `references/gdb-sessions.md` 查看通用流程。探针和连接参数按本 Skill 选择。 [GDB 会话指南](../workflow/references/gdb-sessions.md)

Windows 下优先使用 `py -3` 调用脚本；若 `arm-none-eabi-gdb` 已在 `PATH` 中，`gdb` 子命令可自动发现，不强依赖 skill `config.json`。

## 运行依赖

Windows 或 Linux，Python 3.10+ 和 probe-rs CLI。源码调试需要对应的 GDB。

## 配置

### 环境级配置（skill/config.json）

首次使用前建议在 skill 目录下创建 `config.json`：

```json
{
  "exe": "probe-rs",
  "gdb_exe": "C:\\Program Files\\Arm\\GNU Toolchain mingw-w64-x86_64-arm-none-eabi\\bin\\arm-none-eabi-gdb.exe",
  "gdb_port": 3333,
  "dap_port": 50000,
  "operation_mode": 1
}
```

- `exe`：`probe-rs` 可执行文件路径或命令名
- `gdb_exe`：`arm-none-eabi-gdb` 路径，`gdb` 子命令需要
- `gdb_port`：默认 GDB 端口
- `dap_port`：预留给交互式 DAP 会话
- `operation_mode`：`1` 直接执行 / `2` 输出风险摘要但不阻塞 / `3` 执行前确认

### 工程级配置（.embeddedskills/config.json）

```json
{
  "probe-rs": {
    "chip": "STM32F407VGTx",
    "protocol": "swd",
    "probe": "",
    "speed": 4000,
    "connect_under_reset": false
  }
}
```

- `chip`：芯片型号，`probe-rs` 主后端必填
- `protocol`：`swd` 或 `jtag`
- `probe`：探针选择器，格式 `VID:PID[:Serial]`
- `speed`：调试速率 kHz
- `connect_under_reset`：连接时是否保持 reset

工程参数依次读取 CLI、工程配置和本 Skill 的状态。工具路径依次读取 CLI、本机配置和 PATH。

各层职责：skill `config.json` 提供工具路径与端口等环境级常量；`.embeddedskills/config.json` 提供芯片、协议等工程级参数；CLI 参数在单次调用中覆盖一切。

## 子命令

| 子命令 | 用途 | 风险 |
|---|---|---|
| `list` | 枚举可用探针 | 低 |
| `info` | 查看探针与目标信息 | 低 |
| `flash` | 烧录固件（elf/hex/bin/uf2） | 高 |
| `erase` | 擦除芯片非易失存储 | 高 |
| `reset` | 复位目标芯片 | 高 |
| `read-mem` | 读取内存 | 低 |
| `write-mem` | 写内存 | 高 |
| `attach` / `run` | 包装 probe-rs attach/run | 低 |
| `gdb` | 启动 GDB Server 并执行 one-shot 调试 | 低 |
| `rtt` | 读取 RTT 日志 | 低 |

## 回执语义

- 只有原生进程自然退出 0 才是成功。自然退出非零统一返回 `status=error`、`error.code=nonzero_exit`；`details.returncode` 与 `details.output` 保留原生退出码和 stdout/stderr。失败调用不写入工程配置、成功状态或成功产物。
- `attach`/`run` 使用正数 `--duration` 时，`details.stop_reason` 只有三种取值：
  - `natural_exit`：进程自行退出。退出码 0 为成功；非零按自然失败处理。
  - `termination_unconfirmed`：到时限时进程仍在运行，包装器已请求终止，但原生退出码可能是终止或子进程自然失败（Windows 1 / POSIX -15），无法确认来源。回执为 `status=error`、`error.code=termination_unconfirmed`，保留 `details.returncode`，声明本地观察结束、目标状态未确认；CLI 非零退出，不写配置、状态或产物。
  - `cleanup_timeout`：收尾等待超时（`status=error`、`error.code=cleanup_timeout`），`details.cleanup_seconds` 是实际等待秒数，结果未知。
- `details.termination_requested` 记录包装器是否发起过终止请求；`details.terminated` 仅在能确认由包装器终止时为 true，无法确认时必须为 false。主动终止不证明目标运行成功；需要判断目标状态时，以该次运行的 stdout/stderr、探针回执和后续调试证据为准。

## 典型调用

```bash
# 列出探针
py -3 <skill-dir>/scripts/probe_rs_exec.py list --json

# 烧录 ELF
py -3 <skill-dir>/scripts/probe_rs_exec.py flash --chip STM32F407VGTx --file build/app.elf --json

# 烧录 BIN（必须提供地址）
py -3 <skill-dir>/scripts/probe_rs_exec.py flash --chip STM32F407VGTx --file build/app.bin --address 0x08000000 --json

# 读取内存
py -3 <skill-dir>/scripts/probe_rs_exec.py read-mem --chip STM32F407VGTx --address 0x20000000 --length 16 --width b32 --json

# one-shot backtrace
py -3 <skill-dir>/scripts/probe_rs_gdb.py backtrace --chip STM32F407VGTx --elf build/app.elf --json

# RTT
py -3 <skill-dir>/scripts/probe_rs_rtt.py --chip STM32F407VGTx --json
```

## 核心规则

- 不自动猜测 `chip`，缺失时直接报错
- 多探针场景建议显式提供 `--probe`；若未检测到任何探针，应提示用户检查 USB 连接并重试；若探针配置错误（如 VID:PID 不匹配），应报告具体错误信息并建议运行 `list` 子命令确认可用探针
- `.bin` 烧录必须显式提供地址
- Windows 下若要用 `probe-rs` 驱动 `J-Link`，通常需要切换到 `WinUSB`，这会影响 SEGGER 官方工具继续使用；若仍依赖 J-Link 官方工具链，优先继续用现有 `jlink` skill
