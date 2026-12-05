# 构建、烧录和调试的执行顺序

1. 核对当前工程和用户要求的阶段。用 `read_skill` 按名称打开下表里的执行 Skill。用户只要求「看看为什么一直复位」时，先判断能否从已有串口日志或调试会话取得证据。
2. 明确工程入口、目标和配置。同一工程出现多个候选时，从当前工程设置和会话选择取值，仍有歧义时让用户选。需识别本机工具、探针或端口时，按 [规划与诊断命令](../README.md) 运行 `recommend` 或 `doctor`。执行构建时按 [会话内执行构建](session-build.md) 选择入口。
3. 按实际编译结果决定是否继续。从本次记录取得已确认的固件和符号文件。复用现有文件时明确文件来自哪次构建。多个可能产物需要核对 Target、配置和路径，阶段之间传递选定的文件路径与 SHA-256。烧录与调试可能分别使用 HEX/BIN 和带符号 ELF/AXF。
   Keil 回执出现 `details.artifact_unverified` 时，先按 Keil Skill 对具体子工程和 Target 重建，再从新回执取得可交接的产物。
4. 烧录前核对目标芯片、板卡、探针和固件。BIN 的地址以工程或用户提供的可靠证据为准。按当前会话权限和用户授权调用烧录 Skill，并记录工具是否返回写入及校验结果。CMSIS-DAP/DAPLink 使用 `pyocd`，target 取工程 `<Device>`，Flash 算法来自 CMSIS Pack。
5. 烧录完成后，按用户需求打开串口、RTT 等观测通道，或进入源码级调试。连接原有现场时选附着流程。需要下载、复位、暂停或继续执行时，先检查动作与用户要求一致。记录主动改变的目标状态和退出时的连接状态。
6. 有阶段失败、超时、取消或结果不明时，在该阶段停下。汇报失败阶段、诊断和已有日志，保留上一步已取得的产物。分开报告构建、烧录、运行验证与日志证据。
7. 回退或修改工程文件时使用原子替换。若 `.uvprojx` 等工程文件替换返回 `EPERM`/`EACCES`，暂停该文件的修改；Keil 可能正打开同一工程。请用户关闭后重新读取并重试，不要改用脚本原地覆盖；最终以磁盘复读和构建回执为准。

| 阶段 | Skill |
| --- | --- |
| 发现与构建 | `keil`、`iar`、`gcc`（CMake）、`makefile`、`eide`、`platformio`、`esp-idf` |
| 下载 | `jlink`、`openocd`、`probe-rs`、`pyocd`、`keil`、`platformio`、`esp-idf` |
| 在线调试与异常现场 | IAR 源码断点使用 `read_skill(name="iar", path="references/c-spy.md")`。其他后端用 `jlink`、`openocd`、`probe-rs`、`pyocd`、`platformio`、`esp-idf`、`rtos-debug`，见 [GDB 会话指南](gdb-sessions.md)。 |
| 日志、设备 Shell 和硬件信号 | `serial`、`terminal-session`、`network-debug`、`can-bus`、`modbus`、`instrument-control`、`logic-analyzer` |
| 编译产物与源码分析 | `memory-analysis`、`static-analysis` |

读取 `read_skill` 回执中的实际目录来定位脚本。按顺序调用每一步，等相应命令退出并核对结构化结果或原生工具日志。长时间运行的调试服务器和监听器使用会话进程管理工具，并记录进程标识、监听端点和就绪证据。
