# 规划与诊断命令

使用 Python 3.10+ 在 Windows 或 Linux 上运行。会话中按 `read_skill` 回执的目录定位 `scripts/workflow.py`。命令只读。需要实际构建、烧录或调试时，按 [执行与结果交接](references/execute.md) 加载后端 Skill。

```console
python -B "<skill-dir>/scripts/workflow.py" plan --workspace . --json
python -B "<skill-dir>/scripts/workflow.py" diagnose --workspace . --json
python -B "<skill-dir>/scripts/workflow.py" recommend --workspace . --no-hardware --json
python -B "<skill-dir>/scripts/workflow.py" tool --workspace . --name uv4 --path "<UV4.exe>" --json
```

| 命令 | 使用时机和结果 |
| --- | --- |
| `plan` | 需要查看构建、烧录、调试、观测的候选和前置条件。读 `details.steps` 中的状态、`commands`、`handoff` 和 `requires`。 |
| `diagnose` | 需要定位工程、产物或本机程序和 Python 模块缺项。读 `details.issues` 和 `details.environment`。 |
| `recommend` / `doctor` | 需要结合工具、探针、CMSIS Pack 和串口选择构建、烧录、调试和观测组合。两条命令提供相同发现与推荐。读 `details.hardware` 和 `details.recommendation`，其中包括备选组合及 `upgrade` 缺项。使用 `--no-hardware` 跳过探针和串口扫描。 |
| `tool` | 用户提供完整路径后，登记到工程根 `mcustudio.json` 的 `tools` 段；后续 `diagnose` 和具体 Skill 优先读取。 |

`plan` 和 `diagnose` 的工程发现覆盖 Keil、CMake/GCC 和 EIDE。其他工程入口按 [会话内执行构建](references/session-build.md) 读取对应 Skill。收到 `eide_legacy_json` 时，请用户用 VS Code 的 EIDE 扩展升级为 `.eide/eide.yml`，再重新发现。

`diagnose` 同时解析本机原生工具。读取 `details.environment.native_tools` 中的实际路径、`parameter_sources` 中的来源和 `tool_errors` 中的配置错误。UV4 优先使用 `--uv4`，其次是 `--tool-config` 指定的文件（省略时使用 Skill 本机 `config.json`）、工程 `mcustudio.json` 的 `tools.uv4` 和有界自动发现。自动发现检查 `MCU_UV4`、`KEIL_ROOT`、`KEIL_PATH`、PATH、Windows 注册表和常见安装目录。IAR 支持 `MCU_BUILD_IAR`、`IAR_ROOT`、`EWARM_ROOT`。仍找不到时，请用户提供完整路径，再用 `tool` 子命令登记。

使用推荐结果时复用同次发现的 `details.recommendation.context` 中的 `pack`、`probes` 和 `serial_ports`，连接状态变化时重新发现。CMSIS-DAP/DAPLink 探针、目标、Pack 和 pyOCD 均可用时，推荐 `pyocd`。使用已有 Pack 路径。CH340、CP210 或 FTDI 等标识可缩小端口候选，仍须核对目标板实际连接的端口和接线。

## 参数与工作区配置

`plan` 和 `diagnose` 可通过 `--project`、`--build-profile`、`--firmware`、`--elf` 及各阶段的 `--*-backend` 提供规划参数。调用前用 `--help` 核对可选后端。用 `--tool-config` 指定用户级工具路径 JSON，省略时读取 Skill 目录的 `config.json`。

脚本从工作区 `.mcustudio/embeddedskills/config.json` 的 `workflow` 段读取默认值。

```json
{
  "workflow": {
    "build_backend": "gcc",
    "flash_backend": "probe-rs",
    "debug_backend": "probe-rs",
    "observe_backend": "probe-rs",
    "gcc": { "project": ".", "preset": "debug" },
    "probe-rs": { "chip": "STM32F407VGTx", "protocol": "swd" },
    "firmware": "build/app.hex",
    "elf": "build/app.elf"
  }
}
```

Keil 可设置 `keil.project` 和 `keil.target`。EIDE 可设置 `eide.project`、`eide.config` 和已生成的 `eide.params_file`。OpenOCD 使用 `openocd.board`，或 `openocd.interface` 与 `openocd.target`。工具路径配置参见 [配置示例](config.example.json)。工程 `mcustudio.json.tools` 保存本机路径，不应提交到共享仓库。

J-Link 可从工程同一文件的顶层 `jlink` 段读取 `serial_no`、`gdb_port` 和 `rtt_telnet_port`，兼容原 `workflow.jlink` 字段。可用 `--serial-no`、`--gdb-port` 和 `--rtt-port` 覆盖本次计划。固定 GDB 端口生成原生命令，端口为 `0` 或缺少项目端口时由 J-Link GDB 脚本在执行时解析。烧录仍可用 `workflow.jlink.command_file`，自定义 RTT/SWO 客户端仍可用 `workflow.jlink.observe_argv`。标准 RTT 使用 J-Link 脚本，在执行回执中核对实际探针和端口。

用 `pyocd` 规划烧录或调试需要 `workflow.pyocd.target` 和 `workflow.pyocd.pack`。可选项包括 `probe`、`frequency`、`gdb_port`。目标取当前工程器件，Keil 工程可读取所选 Target 的 `<Device>`。

## 回执

`--json` 输出 UTF-8 JSON，包含 `status`、`action`、`summary` 和 `details`。总体 `status` 表示只读命令是否运行成功。调试步骤带 `background: true` 时，执行阶段要等服务器就绪后再运行下一条命令。步骤含 `handoff` 时，用 `read_skill` 加载其中的 Skill，从回执目录定位 `script`，沿用 `args`。执行 GDB 脚本前选择本次调试子命令，执行 RTT 前核对客户端路径和采集时长。未显示的探针或端口由执行入口解析并回显。
