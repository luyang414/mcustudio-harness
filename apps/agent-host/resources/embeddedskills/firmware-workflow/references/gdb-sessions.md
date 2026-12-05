# GDB 会话

核对板卡、MCU、探针、连接协议和与固件构建匹配的 ELF。探针有歧义时核对序列号。操作目标前，确认实际工具路径及可用版本，并按当前会话权限逐项核对复位、下载、暂停和继续是否符合用户意图。

| 用户意图 | 操作方式 |
|---|---|
| 调试新固件 | 下载并在启动时停机，核对写入和复位结果 |
| 调试板上已有的固件 | 使用原生 GDB 附加到已核对的 GDB Server |
| 采集崩溃或卡死现场 | 优先保留已有停机现场，记录停机原因及触发方式 |
| 多轮跟踪断点或单步 | 保持同一个 GDB 会话 |

记录 ELF 标识、探针、目标、服务端点、实际命令、服务端与 GDB 的输出或回执。能取得时附上停止原因、PC 和源码位置，并标明缺失的寄存器或栈帧。连接失败或超时时，记录失败阶段和最后观测到的目标状态。根据命令记录核对实际完成的动作。需要检查 RTOS 任务时加载 `rtos-debug`。

## 下载固件并在启动时停机

通过 `read_skill` 加载 `openocd` 或 `jlink`，用返回的目录定位脚本。示例中的产物路径相对于工作目录，工具路径、板卡、MCU 和探针标识需要替换。把每条 GDB 命令作为 `--commands` 后的一个独立参数传入。使用可信的本机工具、配置和 ELF。两个脚本都可能更新工程内的 `.mcustudio/embeddedskills` 配置与状态。若 OpenOCD 脚本无法打开包含空格的 ELF 路径，可启动原生 GDB 会话，将 ELF 路径作为独立参数传入。

OpenOCD 使用与实物匹配的板卡配置，或分别指定适配器和目标配置。选择空闲的本机端口，仅在本地监听，检查板卡配置中的启动钩子。J-Link 使用已安装的命令行 GDB Server、准确的 SEGGER 设备名，以及所选探针的序列号（适用时）。

```sh
python -B "<openocd-dir>/scripts/openocd_gdb.py" run --exe "<openocd-exe>" --board "board/example.cfg" --gdb-port 3333 --telnet-port 4444 --gdb-exe "<gdb-exe>" --elf "build/firmware.elf" --json --commands "monitor reset halt" "load" "monitor reset halt" "info registers pc sp"
python -B "<jlink-dir>/scripts/jlink_gdb.py" run --gdbserver-exe "<jlink-gdb-server>" --gdb-exe "<gdb-exe>" --device "<device>" --interface SWD --speed 1000 --serial-no "<probe-serial>" --elf "build/firmware.elf" --json --commands "monitor reset" "monitor halt" "load" "monitor reset" "monitor halt" "info registers pc sp"
```

`load` 通过服务端写入 ELF 指定的加载地址。执行前确认地址与所选目标匹配，核对已安装的服务端是否支持示例中的 `monitor` 命令。若 OpenOCD 目标依赖 `reset-init` 钩子初始化存储器，在加载前使用 `monitor reset init`。加载到 RAM 的镜像需使用对应目标的启动顺序。示例最后的复位和寄存器采样适用于从 Flash 启动。

读取 JSON 的 `status`、`error`、`details` 和执行回执。检查命令记录中的段下载结果，以及复位后的 PC 是否符合预期。一次性脚本在退出时关闭自己启动的服务进程。寄存器值反映采集时的状态。后续步骤依赖同一状态时，使用持续运行的服务器并在同一个 GDB 会话中完成操作。

## 附加到目标上已有的固件

确认实际的服务端点、当前占用者及附加和分离策略，核对服务器在连接和断开过程中是否会复位、暂停或恢复执行。连接与目标匹配的可信端点。维持同一个 GDB 会话，以保留断点、观察点和单步上下文。一次性脚本会新建服务器，其预设的检查命令可能执行 `monitor halt`。连接已有服务器时使用原生 GDB。

```sh
arm-none-eabi-gdb --nx -iex "set auto-load off" -se "build/firmware.elf"
```

```gdb
set pagination off
set may-call-functions off
target remote localhost:3333
info program
info registers pc sp
bt
```

Agent 按会话权限经 exec_command 调用 terminal-session Skill 的本地进程会话。先用 read_skill 取得 terminal 目录，使用可执行文件与参数数组。下表的每个数组是传给 terminal.py 的尾部参数，前面加脚本绝对路径、--workspace、工程路径以及 --json。

| 动作 | 参数数组 |
| --- | --- |
| 启动 GDB | `["start", "local", "--name", "mcu-gdb", "--keep-alive", "--", "<GDB绝对路径>", "--nx", "-iex", "set auto-load off", "-se", "<已核对的ELF>"]` |
| 发送一条调试命令 | ["send", "mcu-gdb", "info registers pc sp", "--eol", "lf"] |
| 等待本次输出 | ["read", "mcu-gdb", "--timeout", "5"] |
| 结束会话 | ["stop", "mcu-gdb"] |

启动调用设置 `run_in_background=true` 并保留 Job ID。`--keep-alive` 将 GDB 和终端进程留在这条受管 Job 内。启动后用 `status` 核对会话就绪，再读取提示符并按同一会话名逐条收发。完成时按目标状态先在 GDB 中分离，再停止终端会话、收集 Job 结果并结束本次启动的服务进程。只需一次采样时可用 GDB 的 `--batch` 和逐条 `-ex` 参数。

将端点替换为服务器实际监听的地址。若已安装的 GDB 缺少某条命令，可改为显式读取内存和寄存器，避免使用会调用目标函数的表达式。用 `info breakpoints`、`frame N`、`info args`、`info locals`、`print variable` 和 `x/i $pc` 查看现场。获授权时用 `break file.c:line` 或 `hbreak function` 设置断点，再按需使用 `continue`、`step`、`next` 或 `finish`。Flash 断点、观察点和单步行为取决于目标和探针。结束会话前核对分离或断开后的目标状态。

需要新建持续会话时，可使用 OpenOCD 脚本的前台 `server` 子命令，板卡与端口参数同上。在单独管理的终端中启动服务，保留 PID 和输出。J-Link 原生命令的参数以已安装版本的帮助为准。`-noir` 请求跳过初始复位，板卡或设备脚本仍可能改变执行状态。

```sh
JLinkGDBServerCL.exe -device "<device>" -if SWD -speed 1000 -port 2331 -select "USB=<probe-serial>" -LocalhostOnly -noir
```

此 J-Link 示例的 GDB 端点为 `localhost:2331`。单独采集 SWO 时，使用 `jlink` Skill 的 SWO 查看器脚本，并核对内核支持、跟踪引脚、内核时钟与 SWO 速率。将查看器输出和 GDB 停止现场分别记录。

## 采集崩溃或卡死现场

在复位、下载或继续执行前收集证据，记录停止发生的方式和时间。调试器主动暂停可取得某个时刻的调用栈。判断是否卡死，需要独立观察目标长期无进展，或依据重复采样对比。

```gdb
info program
info registers
bt full
frame 0
info args
info locals
info threads
x/8i $pc
```

根据目标架构和内存映射确认故障寄存器可用后，读取相关寄存器并查阅对应内核手册。例如，Cortex-M4 可用 `x/2wx 0xe000ed28` 读取 CFSR 和 HFSR。仅在各自的有效标志置位时使用 MMFAR 或 BFAR。若栈回溯失败，保存原始停止原因、PC、LR 和 SP，并用目标工具链的 `addr2line -f -C -e build/firmware.elf ADDRESS` 对照匹配的 ELF 解析地址。离线分析直接使用提供的转储和 ELF。

两个脚本都提供 `crash-report` 子命令。允许新服务的启动行为和调试器主动暂停时，可用它请求寄存器、栈帧、线程信息和反汇编。现场已经捕获故障时，优先使用现有服务器。

缺少库、可执行文件或脚本时说明所需路径。端口忙、探针被占用、目标通信失败或 ELF 不匹配时，给出相应的服务端或 GDB 错误。OpenOCD 脚本在成功的 JSON 回执中可能省略 GDB 的 stderr。记录不完整时，在下次获授权的采集中保留原始诊断输出。保留已取得的证据并标明缺失字段。重连或复位可能改变现场。
