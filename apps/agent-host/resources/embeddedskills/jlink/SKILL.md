---
name: jlink
description: >-
  J-Link flashing and online debugging: probe discovery, firmware flash, memory/register access, reset,
  RTT/SWO logs, halt/resume/step/run-to-breakpoint, call stack and variables. Use for J-Link, JLink, RTT,
  SWO, firmware flashing, registers, reset or online debugging. For CMSIS-DAP/DAPLink use pyocd; for
  serial traffic use serial.
metadata:
  keywords: "J-Link,JLink,RTT,SWO,烧录固件,写内存,读内存,寄存器,复位,在线调试,单步,断点,调用栈,探针"
argument-hint: "[info|flash|read-mem|write-mem|regs|reset|halt|go|step|run-to|rtt|swo|gdb] ..."
---

# J-Link 下载与在线调试

本 skill 提供 J-Link 探针的设备探测、固件烧录、内存读写、寄存器查看、目标复位、RTT 日志读取，以及轻量在线调试和 GDB 源码级调试能力。

选择下载后停机、附加或采集故障现场时，用 `read_skill` 读取 `firmware-workflow` 的 `references/gdb-sessions.md`。

## 运行依赖

Python 3.10+ 和对应系统的 SEGGER J-Link 工具。GDB 调试、RTT、SWO 按子命令准备对应程序与探针。

## 配置

### 环境级配置（skill/config.json）

本机 `config.json` 可选。需要固定工具路径或端口时参考 [配置模板](config.example.json)。各执行脚本会自行读取可选配置。

```json
{
  "exe": "C:\\Program Files\\SEGGER\\JLink\\JLink.exe",
  "gdbserver_exe": "C:\\Program Files\\SEGGER\\JLink\\JLinkGDBServerCL.exe",
  "rtt_exe": "C:\\Program Files\\SEGGER\\JLink\\JLinkRTTClient.exe",
  "gdb_exe": "C:\\Program Files\\Arm\\GNU Toolchain mingw-w64-x86_64-arm-none-eabi\\bin\\arm-none-eabi-gdb.exe",
  "serial_no": "",
  "gdb_port": 0,
  "rtt_telnet_port": 0,
  "swo_command": []
}
```

- `exe`：J-Link Commander 完整路径。已知路径时可直接传 `--exe`。
- `gdbserver_exe`：JLinkGDBServerCL.exe 路径，RTT 和 GDB 调试需要
- `rtt_exe`：JLinkRTTClient.exe 路径
- `gdb_exe`：arm-none-eabi-gdb 路径，GDB 源码级调试需要
- `serial_no`：默认探针序列号，多探针场景下使用
- `gdb_port`：GDB Server 端口，0 由调试脚本选择空闲端口
- `rtt_telnet_port`：RTT 端口，0 表示使用工具默认值
- `swo_command`：可选，完整 SWO viewer 命令数组，供 `jlink_swo.py` 包装
- 高风险动作按宿主权限模式处理：工作区逐次确认，只读不提供写入，完全权限不逐次审批；脚本不自行确认。

### 工程级配置（.mcustudio/embeddedskills/config.json）

在工作区的 `.mcustudio/embeddedskills/config.json` 中管理设备参数及探针绑定。

```json
{
  "jlink": {
    "device": "STM32F407VG",
    "interface": "SWD",
    "speed": "4000",
    "serial_no": "123456789",
    "gdb_port": 0,
    "rtt_telnet_port": 19021
  }
}
```

- `device`：芯片型号（如 STM32F407VG、GD32F470ZG）
- `interface`：调试接口，SWD 或 JTAG，默认 SWD
- `speed`：调试速率 kHz，默认 4000

`device`、`interface`、`speed` 依次读取 CLI、工程配置和本 Skill 的状态，成功执行后会自动写回工程配置。

Commander、GDB 和 RTT 按 `--serial-no`、工程绑定、本机配置、运行状态的顺序选择探针。GDB 和 RTT 端口按 CLI、工程配置、本机配置、默认值解析。已有 `workflow.jlink` 的对应字段用于工程回退。端口允许 `0–65535`。GDB 的 0 表示执行时选空闲端口，RTT 的 0 表示由 SEGGER 工具使用自身默认端口。长期绑定时显式修改工程配置。本轮 CLI 参数在回执中显示为 `cli` 来源。

Commander 的 `details.parameter_sources` 记录探针来源。GDB 的 `context.parameter_sources` 记录探针和端口来源，`details.gdb_port` 给出服务使用的端口。RTT 在启动客户端后输出 `session_started` JSON 事件，包含探针、端口参数和来源。目标日志随后独立输出。

## 子命令

### 基础操作

| 子命令 | 用途 | 风险 |
|--------|------|------|
| `info` | 探测探针与目标连通性 | 低 |
| `flash` | 烧录固件（.hex / .bin / .elf） | 高 |
| `read-mem` | 读取内存区域 | 低 |
| `write-mem` | 写入内存 | 高 |
| `regs` | 查看 CPU 寄存器 | 低 |
| `reset` | 复位目标芯片 | 高 |
| `rtt` | 读取 RTT 日志输出 | 低 |
| `swo` | 包装外部 SWO viewer 为统一事件流 | 低 |

### 在线调试（JLink Commander）

| 子命令 | 用途 | 风险 |
|--------|------|------|
| `halt` | 暂停 CPU，返回寄存器状态 | 低 |
| `go` | 恢复 CPU 运行 | 低 |
| `step` | 单步执行（支持指定步数），返回执行的指令和寄存器 | 低 |
| `run-to` | 设置断点并运行，等待命中后返回状态 | 低 |

### GDB 源码级调试

| 子命令 | 用途 | 依赖 |
|--------|------|------|
| `gdb backtrace/locals` | 查看调用栈和局部变量 | arm-none-eabi-gdb |
| `gdb break/continue/next/step/finish/until` | one-shot 控制执行流 | arm-none-eabi-gdb |
| `gdb frame/print/watch/disassemble/threads/crash-report` | one-shot 源码级诊断 | arm-none-eabi-gdb |

## 执行流程

只查询 J-Link Commander 安装路径时，按第 1 步运行只读诊断并返回结果。

1. J-Link Commander 已有可用路径时向 `jlink_exec.py` 传 `--exe`。只有路径未知时用 `read_skill(name="firmware-workflow", path="references/session-build.md")` 执行只读诊断，从 `details.environment.native_tools.jlink` 取得完整路径。RTT 和 GDB 按子命令传入各自的工具路径。
2. 读取 `.mcustudio/embeddedskills/config.json` 获取工程级配置（device/interface/speed）
3. 读取 `.mcustudio/embeddedskills/state/jlink.json` 获取历史状态
4. 工程参数依次读取 CLI、工程配置和本 Skill 的状态。
5. 若当前动作需要 `device` 且仍为空，直接要求用户补充，绝不猜测
6. 多探针场景未指定 `serial_no` 时，列出探针让用户选择，不自动选择
7. 破坏性动作遵循宿主权限模式；脚本不自行确认
8. 使用模板生成临时 `.jlink` 命令文件，调用 JLink.exe 时带 `-NoGui 1 -ExitOnError 1 -AutoConnect 1`
9. 解析输出和返回码，返回结构化结果
10. 成功执行后，将确认过的 device/interface/speed 写回 `.mcustudio/embeddedskills/config.json`

## 脚本调用

示例中的 `<skill-dir>` 取自 `read_skill(name="jlink")` 回执的 `Directory`。用工程目录作为工作目录，将脚本的绝对路径作为独立参数传给 Python。 四个执行脚本使用 Python 标准库。

### jlink_exec.py — 基础操作 + 轻量调试

```bash
# 探测连通性
python -B "<skill-dir>/scripts/jlink_exec.py" info --exe "<J-Link Commander 完整路径>" --device GD32F470ZG --json

# 烧录固件
python -B "<skill-dir>/scripts/jlink_exec.py" flash --file build/app.hex --device GD32F470ZG --json

# 烧录 .bin（必须提供地址）
python -B "<skill-dir>/scripts/jlink_exec.py" flash --file build/app.bin --device GD32F470ZG --address 0x08000000 --json

# 读取内存
python -B "<skill-dir>/scripts/jlink_exec.py" read-mem --address 0x08000000 --length 256 --device GD32F470ZG --json

# 写入内存
python -B "<skill-dir>/scripts/jlink_exec.py" write-mem --address 0x20000000 --value 0x12345678 --device GD32F470ZG --json

# 查看寄存器
python -B "<skill-dir>/scripts/jlink_exec.py" regs --device GD32F470ZG --json

# 复位目标
python -B "<skill-dir>/scripts/jlink_exec.py" reset --device GD32F470ZG --json

# 暂停 CPU
python -B "<skill-dir>/scripts/jlink_exec.py" halt --device GD32F470ZG --json

# 恢复运行
python -B "<skill-dir>/scripts/jlink_exec.py" go --device GD32F470ZG --json

# 单步执行（3 步）
python -B "<skill-dir>/scripts/jlink_exec.py" step --device GD32F470ZG --count 3 --json

# 运行到断点地址
python -B "<skill-dir>/scripts/jlink_exec.py" run-to --device GD32F470ZG --address 0x08001234 --timeout-ms 3000 --json
```

通用可选参数：`--interface SWD|JTAG`、`--speed 4000`、`--serial-no <序列号>`、`--exe <JLink.exe路径>`

### jlink_rtt.py — RTT 日志读取

```bash
python -B "<skill-dir>/scripts/jlink_rtt.py" --device GD32F470ZG --json
```

可选参数包括 `--serial-no`、`--channel`、`--duration`、`--rtt-port`、`--gdbserver-exe` 和 `--rtt-exe`。

RTT 工作原理：脚本先通过 JLinkGDBServerCL.exe 建立调试连接，再启动 JLinkRTTClient.exe 读取 RTT 数据。`--json` 模式输出 JSON Lines。

### jlink_swo.py — SWO 事件流包装

```bash
# 使用 config.json 里的 swo_command
python -B "<skill-dir>/scripts/jlink_swo.py" --json

# 或显式传入 viewer 命令
python -B "<skill-dir>/scripts/jlink_swo.py" \
  --viewer-cmd JLinkSWOViewerCL.exe -device GD32F470ZG -itf SWD -speed 4000 \
  --json
```

`jlink_swo.py` 不直接实现 SWO 协议，而是把外部 viewer 的 stdout/stderr 统一包装成 JSON Lines，便于上层 workflow 或 AI 继续消费。

### jlink_gdb.py — GDB 源码级调试（需要 arm-none-eabi-gdb）

```bash
# 执行自定义 GDB 命令序列
python -B "<skill-dir>/scripts/jlink_gdb.py" run \
  --gdbserver-exe <路径> --gdb-exe <arm-none-eabi-gdb路径> \
  --device GD32F470ZG --elf build/app.elf \
  --commands "break main" "continue" "backtrace" "info locals" --json

# 快捷：获取调用栈
python -B "<skill-dir>/scripts/jlink_gdb.py" backtrace \
  --gdbserver-exe <路径> --gdb-exe <路径> \
  --device GD32F470ZG --elf build/app.elf --json

# 快捷：查看局部变量
python -B "<skill-dir>/scripts/jlink_gdb.py" locals \
  --gdbserver-exe <路径> --gdb-exe <路径> \
  --device GD32F470ZG --elf build/app.elf --json
```

GDB 调试需要 ELF 文件才能进行源码级调试（断点到函数名、查看变量）。没有 ELF 时仍可使用地址级调试。

## 输出格式

所有脚本以 JSON 格式返回，基础字段为 `status`（ok/error）、`action`、`summary`、`details`，并可能附带 `context`、`artifacts`、`metrics`、`state`、`next_actions`、`timing`。流式观测命令使用 JSON Lines，并统一输出 `source`、`channel_type`、`stream_type`。

成功示例：
```json
{
  "status": "ok",
  "action": "halt",
  "summary": "已暂停，PC=0x08049ABC",
  "details": {
    "device": "GD32F470ZG",
    "registers": { "PC": "0x08049ABC", "R0": "0x00000004", "..." : "..." }
  }
}
```

step 示例（包含执行的指令）：
```json
{
  "status": "ok",
  "action": "step",
  "summary": "单步3次，PC=0x08049AB4",
  "details": {
    "steps": [
      { "address": "0x08049AB8", "opcode": "80 1B", "instruction": "SUBS R0, R0, R6" },
      { "address": "0x08049ABA", "opcode": "A8 42", "instruction": "CMP R0, R5" },
      { "address": "0x08049ABC", "opcode": "FA D3", "instruction": "BCC #-0x0C" }
    ],
    "registers": { "PC": "0x08049AB4", "..." : "..." }
  }
}
```

run-to 示例（断点命中）：
```json
{
  "status": "ok",
  "action": "run-to",
  "summary": "断点命中 @ 0x08049AB4，PC=0x08049AB4",
  "details": {
    "bp_address": "0x08049AB4",
    "bp_hit": true,
    "registers": { "PC": "0x08049AB4", "..." : "..." }
  }
}
```

## 核心规则

- 不自动猜测 `device` 芯片型号，缺失时必须询问用户
- 多探针场景不自动选择探针，必须让用户指定序列号
- `.bin` 文件必须显式提供烧录地址，缺失时报错
- 烧录成功要求本次 Commander 下载段返回成功标记、进程退出码为 0 且没有失败记录。以回执的 `status` 和 `details.verified` 为准
- 连接失败时给出排查建议（检查连线、供电、接口类型、速度），不自动尝试更激进参数
- 烧录、写内存、复位在参数完整且用户意图明确时直接执行
- `run-to` 的断点在单次 JLink 会话内完成设置和清除，不存在跨会话 handle 问题
- 结果回显中始终包含目标芯片、接口类型和执行动作
- 可通过 CLI 或本 Skill 的工程配置指定固件和 ELF 路径
- `last_flash`/`last_debug` 等运行状态继续写入 `.mcustudio/embeddedskills/state/jlink.json`

## 调试典型工作流

### 快速排查（JLink Commander）

```
halt → regs → read-mem → step → go
```
适合查看当前执行位置、寄存器状态、内存值，无需 ELF 和 GDB。

### 断点调试（JLink Commander）

```
run-to(address) → regs → read-mem → go
```
在指定地址设置断点并等待命中，查看此时的状态。

### 源码级调试（GDB）

```
gdb run --elf app.elf --commands "break main" "continue" "backtrace" "info locals"
```
需要 ELF 文件和 arm-none-eabi-gdb，支持函数名断点和变量查看。

## 参考

遇到芯片型号问题时可查阅 `references/common_devices.md`。
