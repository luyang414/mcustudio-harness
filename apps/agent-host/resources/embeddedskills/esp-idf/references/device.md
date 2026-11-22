# ESP-IDF 设备操作

## 查找并绑定串口

在同一个 ESP-IDF 环境中运行 `python -m serial.tools.list_ports -v`，从端口、描述、VID/PID、USB 序列号或物理位置关联用户指定的板卡。明确选择 `$port`（例如 `COM3` 或 `/dev/ttyUSB0`），遵循用户授权的芯片、端口、镜像和动作。重查设备枚举及产物后执行。串口打开失败时检查占用和当前账户权限，连接失败时结合板卡的启动模式和 USB 复位设置定位。

## 烧录和擦除

```powershell
idf.py -C "$project" -B "$build" -p "$port" -b 460800 flash
idf.py -C "$project" -B "$build" -p "$port" erase-flash
```

选择一个动作并使用合适的烧录波特率。`flash` 可能先构建，确认范围应覆盖该行为。烧录以 IDF 的 bootloader、分区表、应用和附加分区的实际映射为准，盘点可用 `idf_artifacts.py`。整片擦除会移除固件、分区表及数据分区，应单独获得对应授权。

如果只允许写入已审核产物，用同一 SDK 环境中的 esptool（`python -m esptool --help`）。从构建输出的实际 esptool 命令或生成的 `flash_args` 确定参数。当前 CLI 支持该语法时，以下为普通未加密构建示例，cwd 是指定构建目录，`$target` 与清单芯片一致。示例复位策略需替换为构建配置选中的策略，命令名称由所安装的版本决定。

```powershell
python -m esptool --chip "$target" --port "$port" --baud 460800 --before default_reset --after hard_reset write_flash '@flash_args'
```

核对 `flash_args` 的启动选项和逐项 offset/路径与清单一致，执行前复核每个文件的 SHA-256。若参数文件版本不兼容，以独立参数传入与实际构建一致的 flash 选项、地址和路径。按生成命令保留 stub 选择及复位选项。使用加密、安全启动或签名镜像时，先查项目对应的 SDK 流程和设备状态，遵守其专用 Flash 目标与选项。普通示例仅针对未加密固件。

报告写入请求所用的端口、芯片、地址和镜像路径，保留日志、原生退出码和 esptool 是否报告写入或校验完成。工具成功只覆盖其报告的动作。

## 串口监视

```powershell
idf.py -C "$project" -B "$build" -p "$port" monitor
```

从 `project_description.json` 确认符号 ELF，并用对应固件版本解码日志。默认波特率按项目配置，若需覆盖则查看当前版本帮助。监视器可能通过 DTR/RTS 复位板卡，保留现场时先核查该版本的 `--no-reset` 选项和接线。使用可交互终端，`Ctrl+]` 退出。按请求采集给定时段或直到指定字符串，报告实际日志与退出状态。

## JTAG 调试

选择与芯片、开发板和适配器匹配的 Espressif OpenOCD 配置。在已激活的 SDK shell 检查 OpenOCD 版本、`OPENOCD_SCRIPTS` 和所选配置文件。核对配置中的接口与 target，使用该适配器支持的序列号选择方式，或明确唯一连接的探针。确认工作目录、`$build` 中 ELF 及其哈希、正在连接的板卡与本机 GDB 端口。板卡配置来自选定开发板的文档，以下仅为 ESP32-S3 内置 USB-JTAG 示例。

```powershell
idf.py -C "$project" -B "$build" openocd --openocd-commands '-f board/esp32s3-builtin.cfg'
idf.py -C "$project" -B "$build" gdb
```

先在终端启动 OpenOCD，确认日志显示指定 target 和 GDB 监听端口，再在第二个同版本 SDK 终端启动 GDB。按 `project_description.json` 的 `gdbinit_files` 检查连接命令、端口及初始化是否会复位、停机或续跑。需保留现场时，使用同一 SDK 的目标架构 GDB 和准确 ELF 手动连到已核对的服务，避免带复位、下载或续跑的初始化。读取目标状态前取得对应权限。记录连接日志和 GDB 实际观察，结束时按需退出 GDB 并关闭本次启动的 OpenOCD。
