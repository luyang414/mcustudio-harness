---
name: pyocd
description: >-
  Use pyOCD over CMSIS-DAP / DAPLink probes to enumerate probes, flash, reset, and mass-erase, with the
  target and Flash algorithm from a CMSIS Pack. Use for boards that J-Link/OpenOCD do not support (such as
  PY32) and for on-board debuggers that expose only CMSIS-DAP. For J-Link probes use the matching probe Skill;
  for general OpenOCD probes use the other probe Skill; use a serial Skill for serial traffic.
metadata:
  keywords: "pyOCD,CMSIS-DAP,DAPLink,烧录,复位,整片擦除,CMSIS Pack,PY32,探针"
---

# pyOCD / CMSIS-DAP

需要 Python 3.10+ 与 `pyocd`。目标芯片和 Flash 算法来自 CMSIS Pack；探针是 CMSIS-DAP/DAPLink 时使用本 Skill，而不是 `jlink` 或 `openocd`。

```console
python -B <skill-dir>/scripts/pyocd_tool.py list --json
python -B <skill-dir>/scripts/pyocd_tool.py flash --file build/app.hex --target PY32F072xB --pack <sdk>/Packs/MDK/Puya.PY32F0xx_DFP.1.2.7.pack --json
python -B <skill-dir>/scripts/pyocd_tool.py reset --target PY32F072xB --pack <sdk>/Packs/MDK/Puya.PY32F0xx_DFP.1.2.7.pack --json
python -B <skill-dir>/scripts/pyocd_tool.py erase --target PY32F072xB --pack <sdk>/Packs/MDK/Puya.PY32F0xx_DFP.1.2.7.pack --mass --json
```

- 先用 `list` 确认探针；`pyocd` 可能把板载 DAPLink 识别成其他开发板（例如 NUCLEO-F103RB），必须用工程 `<Device>` 或 Pack 中的准确 target 覆盖。
- `--target` 取工程声明的芯片型号（Keil `.uvprojx` 的 `<Device>`），`--pack` 取 SDK 的 `Packs/MDK/*.pack` 或已安装的 DFP。`--pack` 可省略：脚本会从镜像/工程目录向上查找 `Packs/MDK/*.pack`；仍找不到时，仅当 pyOCD 已内置该 target 才能继续。
- 烧录前确认镜像和 target 匹配；`flash` 返回 0 且出现 `programmed`/`identical` 统计才算完成。`identical` 表示板上内容与镜像一致，不表示本次重新写入。
- 复位会改变目标运行状态；`erase --mass` 清除整片 Flash，仅在用户明确要求时执行。
- 需要源码级调试时，用 `pyocd gdbserver --pack <pack> -t <target> -p 3333 --elf <elf>` 启动服务，再按 `firmware-workflow` 的 GDB 会话指南连接；长时间运行的服务用会话进程管理工具记录 PID 和端口。
- 一次命令完成调试采集可用同目录的 `pyocd_gdb.py`：

```console
python -B <skill-dir>/scripts/pyocd_gdb.py run --pack <pack> --target PY32F072xB ^
  --probe <probe-uid> --elf <project>/MDK-ARM/Output/Project.axf ^
  --gdb-exe <arm-none-eabi-gdb> --json ^
  --commands "monitor reset halt" "break main" "continue" "info registers pc sp" "bt"
```

`pyocd_gdb.py` 会启动临时 GDB Server、执行命令、解析 `pc`/`sp`/栈帧并在退出时清理服务器；`break`、`print`、`locals`、`crash-report` 等动作也可直接使用。
- 失败时保留原生退出码、stdout/stderr 和 `error.code`；`pyocd_not_found` 表示未安装，`nonzero_exit` 表示探针/目标/镜像错误，`timeout` 表示命令超时。

板卡与串口验收的可复现步骤见 [PY32F072-STK 示例](references/py32f072-stk.md)。
