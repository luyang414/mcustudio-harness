---
name: firmware-workflow
description: >-
  Entry point for MCU project creation, designing, adding or changing peripheral firmware (such as UART logging, timer PWM or ADC sampling),
  and coordinated build, flash or firmware debugging. Use serial for viewing or diagnosing serial output from the host.
  For an empty project or a vendor template, read references/project-create.md and use mcu_project.
  Identifies the project and firmware, checks local tools and probes, recommends the build/flash/debug
  combination, and chains compile, flash, break-at-main, breakpoint stepping, and crash-scene capture.
  Use for project-specific diagnosis such as HardFault, bootloader/OTA invalid header, crash-scene
  capture, or multi-step build/flash/debug work, even when the user asks a question. Use the matching
  specific Skill for a single build, flash/debug, or serial task. For product-stage planning, next-step
  choices, or multi-stage requirements use embedded-product-planning.
metadata:
  keywords: "编译,构建,固件,烧录,调试,下载,断点,break main,崩溃,HardFault,bootloader,OTA,invalid header,crash scene,工程,探针,多阶段,新建工程,创建工程,外设接入,外设代码生成,波特率修改,编译这个工程,烧进去,启动失败,固件调试"
argument-hint: "[plan|diagnose|doctor|recommend] ..."
---

# Workflow

支持 Windows 和 Linux，需 Python 3.10+。原生工具由用户按工程选用，规划可在工具缺失时返回缺项。

## 先识别任务与入口

先确认请求属于哪一类，再决定读取哪些内容：

- **创建 MCU 工程**：读取 [会话内新建工程](references/project-create.md)。
- **分析已有 MCU 工程的外设方案，或接入、调整外设代码**：先读取 [外设分析与接入](references/peripheral-integration.md)，再按实际目标和外设加载系列资料。只观察电脑端串口输出时使用 `serial`。
- **只要求编译或构建**：读取 [会话内执行构建](references/session-build.md)，按工程入口加载对应 Skill。
- **要求方案或检查**：按任务读工程和相关 Skill。需要生成构建、烧录、调试步骤或诊断本机工具时，可在支持命令执行的会话中运行下面的 `plan`/`diagnose`。
- **串联多个阶段**：读取 [执行与结果交接](references/execute.md)，按阶段加载 Skill 后逐步执行并核对结果。

`plan`/`diagnose` 的工程发现与构建建议只覆盖 **Keil（.uvprojx/.uvproj）、CMake/GCC、EIDE**。其他入口直接加载各自的 Skill，不要把回执里的「未发现工程」当成工程不存在：

| 工程入口 | 用 `read_skill` 加载 |
| --- | --- |
| IAR EWARM `.ewp` | `iar` |
| 原生 `Makefile`（无 CMake） | `makefile` |
| PlatformIO `platformio.ini` | `platformio` |
| ESP-IDF（`project.cmake`、`idf.py`） | `esp-idf` |

同一工程存在多个候选入口或配置时，先用用户指定项和工程信息消歧，仍无法确定再询问。CMake 生成目录中的 Makefile 属于 CMake 工程，按 `gcc` 的 CMake 流程处理。

```console
python <skill-dir>/scripts/workflow.py plan --workspace . --json
python <skill-dir>/scripts/workflow.py diagnose --workspace . --json
```

- `plan` 按构建、烧录、调试、观测列出步骤，输出可用的参数数组和工作目录，或列出候选与前置条件。
- `diagnose` 检查工程文件、产物和工具路径，返回问题及建议，同时列出当前 Python、可发现的依赖模块与本机程序路径。工程发现和构建建议同样只覆盖上述三类。
- `doctor` 在 `diagnose` 基础上扫描 CMSIS-DAP 探针、串口、目标芯片与 CMSIS Pack，并返回 `recommendation`。
- `recommend` 按工程入口、已安装工具、探针兼容性和串口选择，输出 `build`、`flash`、`debug`、`observe` 的最佳可用组合、备选组合和 `upgrade` 缺项。CMSIS-DAP 优先推荐 `pyocd`；Keil 原生调试作为人工备选。`--no-hardware` 可跳过探针和串口扫描。

```console
python <skill-dir>/scripts/workflow.py doctor --workspace . --json
python <skill-dir>/scripts/workflow.py recommend --workspace . --json
python <skill-dir>/scripts/workflow.py recommend --workspace . --no-hardware --json
```

环境发现只跑一次；后续直接复用 `recommendation.context` 中的 `pack`、`probes` 和 `serial_ports`。不要把 CMSIS Pack 复制到工作区，也不要把 DAPLink 的 CDC 串口当作目标 USART；目标串口优先 CH340/CP210/FT232/FTDI。

两条命令只读。支持 `--project`、`--build-profile`、`--firmware`、`--elf` 和各阶段的 `--*-backend`。工程默认值用工作区 `.embeddedskills/config.json` 的 `firmware-workflow` 段，桌面传入 `--tool-config` 指定用户级工具路径文件，独立运行使用 Skill 的配置示例。输出是 UTF-8 JSON，基本字段为 `status`、`action`、`summary` 和 `details`。

## 选用 Skill

| 任务 | 用 read_skill 加载 |
| --- | --- |
| 编译 | keil、iar、gcc（CMake）、makefile、eide、platformio、esp-idf |
| 烧录 | keil、jlink、openocd、probe-rs、pyocd、platformio、esp-idf |
| 调试与 RTOS | openocd、jlink、probe-rs、pyocd、rtos-debug、terminal |
| 观测与设备通信 | serial、can、modbus、visa、logic-analyzer、net |
| 固件与源码分析 | memory-analysis、static-analysis |

串口验证前必须先 `read_skill` 加载 `serial`，再调用 `serial_*` 脚本；不要跳过 Skill 直接猜测串口脚本参数。

如果 `details.hints` 含 `eide_legacy_json`，说明工程仍是旧版 `.eide/eide.json`；让用户用 VS Code 打开工程，EIDE 扩展会自动升级为 `.eide/eide.yml`，升级后重新运行 `recommend`，不要解析旧 JSON。

完整配置与返回约定见 [README](README.md)。

CMSIS-DAP / DAPLink 探针（包括只提供 CMSIS-DAP 的板载调试器）使用 `pyocd`：target 取工程 `<Device>`，Flash 算法来自 SDK 的 `Packs/MDK/*.pack`。`recommend` 在探针、目标、Pack 和 pyOCD 均可用时优先推荐 `pyocd`；`plan --flash-backend pyocd` 或 `--debug-backend pyocd` 需要 `workflow.pyocd` 中的 `target`、`pack`，可选 `probe`、`frequency`、`gdb_port`。

收到「编译」或「构建」请求时，按 [会话内执行构建](references/session-build.md) 识别工程入口并加载对应 Skill。IAR、原生 Makefile、PlatformIO、ESP-IDF 直接使用各自 Skill，不受 `plan` 的工程发现范围限制。

用户要求串联多个阶段时，读取 [执行与结果交接](references/execute.md)。按工程和目标分别加载对应 Skill，再逐步执行和核对结果。只要求方案时，给出建议、依据和验证方式。

需要选择下载后停机、附加到已有 GDB Server、跟踪断点或采集崩溃现场时，先核对目标状态，再按实际调试后端加载 `openocd`、`jlink`、`probe-rs` 或 `pyocd` 等对应 Skill。 [GDB 会话指南](references/gdb-sessions.md)
