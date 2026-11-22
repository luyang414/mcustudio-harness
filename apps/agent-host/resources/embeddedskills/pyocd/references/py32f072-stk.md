# PY32F072-STK 上的编译 / 烧录 / 串口验收

本文件记录已实测的 PY32F072-STK + CMSIS-DAP 组合。换板或换 SDK 版本时按实际工程和 Pack 替换路径与 target。

## 工具与目标

| 项 | 实测值 |
|---|---|
| 调试探针 | 板载 CMSIS-DAP/DAPLink，`USB\VID_0D28&PID_0204`；`pyocd list` 可能显示 `NUCLEO-F103RB` |
| 串口 | CH340 `COM10`，115200-8-N-1；DAPLink 的 `COM7` 未接到目标 USART |
| 目标 | Keil 工程 `<Device>` 为 `PY32F072xB`；Pack 内 Flash 算法 `PY32F072xx_128.FLM`（按容量选择） |
| CMSIS Pack | `<sdk>/Packs/MDK/Puya.PY32F0xx_DFP.1.2.7.pack` |
| Keil | `%LOCALAPPDATA%\Keil_v5\UV4\UV4.exe`；Target 名 `Project` |
| 构建产物 | `MDK-ARM/Output/Project.hex`、`Project.axf` |

## 编译

在工程 `MDK-ARM` 目录执行；`-r` 为全量重建，`-b` 为增量：

```powershell
& "$env:LOCALAPPDATA\Keil_v5\UV4\UV4.exe" -r Project.uvprojx -j0 -t Project -o build.log
```

以日志中的 `0 Error(s)` 和重新生成的 `Output/Project.hex` 为成功判据。日志在工程目录，产物路径相对 `MDK-ARM`。

## 烧录

```powershell
python -B <skill-dir>/scripts/pyocd_tool.py flash `
  --file <project>\MDK-ARM\Output\Project.hex --target PY32F072xB --frequency 1000000 `
  --pack <sdk>\Packs\MDK\Puya.PY32F0xx_DFP.1.2.7.pack --json
```

`--json` 由本 Skill 的包装脚本提供，pyOCD 原生命令没有该选项；直接调用 `python -m pyocd` 时去掉 `--json`。

必须显式传 `--target`（pyOCD 原生短选项为 `-t`）：探针固件报告的是 `NUCLEO-F103RB`，不能据此推断目标。`programmed N bytes` 表示本次写入；`identical N bytes` 表示板上内容已与镜像一致（未重写），两者都是成功回执，但含义不同。

## 串口验收

先打开 COM 口，再复位目标，读取启动提示；按样例发送数据后读取回显。复位可用：

```powershell
python -B <skill-dir>/scripts/pyocd_tool.py reset `
  --target PY32F072xB --pack <sdk>\Packs\MDK\Puya.PY32F0xx_DFP.1.2.7.pack --json
```

五个 USART 样例的实测行为：

| 工程 | 串口 | 操作 | 期望 |
|---|---|---|---|
| `USART_HyperTerminal_Polling` | 115200 | 复位后等提示，发送 12 字节 `01..0C` | 回显 12 字节 + `Example Finished` |
| `USART_HyperTerminal_IT` | 115200 | 同上 | 回显 12 字节 + `Example Finished` |
| `USART_HyperTerminal_DMA` | 115200 | 同上 | 回显 12 字节 + `Example Finished` |
| `USART_HyperTerminal_IndefiniteLengthData_IT` | 115200 | 复位后直接发送 ≤128 字节 | 回显同样字节，无启动提示 |
| `USART_HyperTerminal_AutoBaund_IT` | 9600 | 复位后发送 `0x7F` | 回显 `Auto BaudRate Test` |

验收时记录：COM 口、波特率、复位方式、发送字节（Hex）、收到的原始字节、是否出现预期字符串。只读日志请求不应发送任何字节。

## 已知边界

- 只安装 `pyocd` Python 包即可；探针无需额外驱动（Windows 使用 WinUSB/HID）。
- `pyocd flash` 的默认擦除是 sector；整片擦除用 `erase --mass`，会清除全部 Flash。
- 板载 DAPLink 的 VCP（`COM7`）不是目标 USART；不要把串口助手接到它上面。
- 若换用 IAR 工程，`IarBuild.exe` 在 `D:\Soft\iar\ewarm-9.60.3\common\bin\iarbuild.exe`（本机实测），Flash 仍需按 target + Pack 通过 pyOCD 或对应工具完成。
