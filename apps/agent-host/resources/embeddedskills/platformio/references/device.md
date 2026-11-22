# PlatformIO 上传与调试

## 上传

```powershell
& $pio device list --serial --json-output
& $pio run -d $project -e $envName -t upload --upload-port $port
```

`device list` 输出串口及可用的描述和硬件标识。用用户指明的端口和 USB 标识、序列号或物理连接确认匹配。`upload_port` 只适用于对应上传协议。用于编程器、OTA 或自定义 `upload_command` 时，按该后端的实际选择参数绑定探针序列号或目标地址，核对配置中的 `upload_protocol` 和 `upload_flags`。串口列表只覆盖串口设备，探针按厂商工具枚举。多个设备且后端无法显式选择时，请用户确定唯一连接。

`run -t upload` 可以先构建，所以操作授权应覆盖所选项目、环境、板卡、协议、端口或探针及可能的构建。执行前重新核对绑定。若只授权上传已审核字节，使用已知后端直接指定相同哈希的文件及所需地址或镜像清单。用原生日志记录实际上传的路径、目标、退出码及后端报告的校验结果。卡在连接或复位时先检查端口占用、引脚/启动模式和后端诊断。

## 准备符号与探针

从有效配置确认 `debug_tool`、`debug_port`、`debug_server`、`debug_load_cmds`、`debug_init_cmds` 和 `debug_init_break`。根据需要检查平台板卡定义、服务器参数以及后端如何选择序列号。把实际 ELF 路径及哈希、已知板上版本、架构、探针和 GDB 服务地址绑定到这次会话。远程 GDB 端口只标识服务，需同时确认该服务控制的探针和板卡。

## 下载并停机

在 `pio debug --help` 支持相应选项时，可使用下面的命令。第一行准备选定环境的调试构建，完成后从日志和输出目录确认符号文件。第二行会按选定调试后端初始化目标并下载，且在需要时可能再次构建。

```powershell
& $pio debug -d $project -e $envName
& $pio debug -d $project -e $envName --interface gdb --load-mode always
```

先核对后端实际的下载、复位及断点初始化。若用户要求在某一指令或 `main` 停住，核对当前配置的断点和运行步骤，收到 GDB 的停止原因及 PC 后再报告。也可使用已绑定的 OpenOCD 会话，在 GDB 中按批准的顺序执行 `monitor reset halt`、`load`、`monitor reset halt`，最后用 `info registers` 和 `bt` 检查结果。以上 monitor 命令为 OpenOCD 示例，其他后端应使用其支持的命令。

## 附加或采集崩溃现场

附加和崩溃采集优先使用与目标架构匹配的 GDB 和已绑定的探针服务器，直接打开与在板固件匹配的 ELF。PlatformIO 的 `--load-mode manual` 仍可在缺少 ELF 时触发构建，调试初始化也可能复位或运行目标。在现场保留场景，应先核对服务脚本会怎样连接与退出，并避免运行包含 `load`、复位、初始化断点或 `continue` 的调试初始化脚本。

```powershell
& $gdb -nx -q $elf
```

在 GDB 中执行 `target extended-remote localhost:3333`（替换为已绑定端点）。使用 `info program` 检查状态。若目标在运行，寄存器和回溯采集需要停机权限。已授权采集崩溃现场时，OpenOCD 可通过 `monitor halt` 请求暂停，捕获停止原因、`info registers`、`bt full` 和 `info threads`。根据芯片参考手册读取适用的故障寄存器，先确认内核是否存在这些寄存器，并遵循读取副作用说明。记录由工具触发的停机及符号匹配依据，工具停机与固件崩溃证据应分别报告。

在附加前确认后端的断开行为，部分后端会在 detach 后恢复执行。会话结束时按授权处理目标停留状态，只关闭本次启动的服务进程。保留 GDB 或探针日志和退出码，分别核对连接、下载、停止、现场采集各步。交互命令失效、超时或取消时报告停在何处以及最后观察到的目标状态。
