# MCU Studio 的嵌入式 Skill

使用 `read_skill` 打开对应 Skill。按 Skill 中的依赖和参数选择本机工具，使用当前工程作为命令工作目录。用户要求跨阶段完成任务时，从 [firmware-workflow](firmware-workflow/SKILL.md) 开始。

| embed-ai-tool 能力 | 对应 Skill | 操作 |
| --- | --- | --- |
| `build-cmake` | [gcc](gcc/SKILL.md) | 发现 CMake 工程、选择 Preset、配置、构建 |
| `build-keil` | [keil](keil/SKILL.md) | 发现 MDK 工程、枚举 Target、构建与重建 |
| `build-iar` | [iar](iar/SKILL.md) | 枚举 EWARM 配置，调用 IarBuild |
| `build-makefile` | [makefile](makefile/SKILL.md) | 选择原生 Makefile、目标和配置，调用 Make |
| `build-platformio` | [platformio](platformio/SKILL.md) | 选择工程环境并构建 |
| `build-idf` | [esp-idf](esp-idf/SKILL.md) | 选择 ESP 芯片、构建目录和配置并构建 |
| `flash-keil` | [keil](keil/SKILL.md) | 查同目标的成功构建并使用 UV4 烧录 |
| `flash-openocd` | [openocd](openocd/SKILL.md) | 绑定板卡和探针配置，烧录与验证 |
| `flash-jlink` | [jlink](jlink/SKILL.md) | 指定设备与探针，烧录并读取工具结果 |
| `flash-cmsis-dap` | [pyocd](pyocd/SKILL.md) | 枚举 CMSIS-DAP 探针，按 CMSIS Pack 的 target 烧录、复位和整片擦除 |
| `flash-platformio` | [platformio](platformio/SKILL.md) | 按构建环境和上传配置上传 |
| `flash-idf` | [esp-idf](esp-idf/SKILL.md) | 按指定端口下载并打开监视器 |
| `debug-gdb-openocd` | [openocd](openocd/SKILL.md)、[GDB 会话指南](firmware-workflow/references/gdb-sessions.md) | 下载调试、附加、采集异常现场 |
| `debug-jlink` | [jlink](jlink/SKILL.md)、[GDB 会话指南](firmware-workflow/references/gdb-sessions.md) | 下载调试、附加、采集异常现场与 RTT |
| `debug-cmsis-dap` | [pyocd](pyocd/SKILL.md)、[GDB 会话指南](firmware-workflow/references/gdb-sessions.md) | 启动 pyOCD GDB Server 后下载、附加和采集异常现场 |
| `debug-platformio` | [platformio](platformio/SKILL.md) | 按构建环境启动调试 |
| IAR C-SPY 源码调试 | [iar](iar/SKILL.md)、[C-SPY 批处理调试](iar/references/c-spy.md) | 复用当前 EWARM 配置和符号文件，采集源码断点与变量 |
| `rtos-debug` | [rtos-debug](rtos-debug/SKILL.md) | 用 GDB 和符号文件检查 RTOS 任务和内核证据 |
| `serial-monitor` | [serial](serial/SKILL.md) | 选择串口、监听、发送、记录 |
| `serial-shell` | [serial 的 Shell 功能](serial/references/shell.md) | 根据提示符或静默间隔逐条执行设备命令 |
| `modbus-debug` | [modbus](modbus/SKILL.md) | RTU/TCP 读取、写入、扫描和监测 |
| `can-debug` | [can-bus](can-bus/SKILL.md) | 探测接口、监听、发送、记录、DBC 解码和 RTR 查询 |
| `visa-debug` | [instrument-control](instrument-control/SKILL.md) | SCPI 查询和写入、捕获波形和截图 |
| `logic-analyzer` | [logic-analyzer](logic-analyzer/SKILL.md) | 信号采集、协议解码并导出 |
| `memory-analysis` | [memory-analysis](memory-analysis/SKILL.md) | 从 ELF 或链接 Map 提取占用和符号大小 |
| `static-analysis` | [static-analysis](static-analysis/SKILL.md) | 使用编译数据库、编译器或分析器检查源码 |
| `firmware-workflow` | [firmware-workflow](firmware-workflow/SKILL.md) | 规划并逐步调用上述 Skill，依据每步产物和结果决定是否继续 |

包内另有 [EIDE](eide/SKILL.md)、[probe-rs](probe-rs/SKILL.md)、[网络诊断](network-debug/SKILL.md)和[终端](terminal-session/SKILL.md)。工具、板卡、协议插件和分析器支持范围见对应 Skill。
