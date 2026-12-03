# 会话内执行构建

从当前工作区和会话选择识别工程入口。用户指定工具链时只检查该类工程。用户只说「编译」时，读取工程文件和说明，核对入口及目标。存在多个可用入口或目标且会话中还未选定时，列出路径和配置，请用户选择。

需要排查工程入口或本机工具缺项时，使用 [规划与诊断命令](../README.md) 中的 `diagnose`，再核对适用范围和实际入口。

| 工程入口 | 用 `read_skill` 加载 | 核对内容 |
| --- | --- | --- |
| Keil MDK `.uvprojx` / `.uvproj` | `keil` | 用脚本枚举 Target，核对 `UV4.exe` 的实际路径。Windows 默认安装常在 `%LOCALAPPDATA%\Keil_v5\UV4\UV4.exe`；先查本机配置和 PATH，找不到时用该路径或用户提供的路径。确认 Target 名（常见为 `Project`）和 `MDK-ARM/Output/*.hex` 产物。 |
| IAR EWARM `.ewp` | `iar` | 用脚本枚举 Configuration 并核对 IarBuild 路径，再运行匹配配置的原生命令。 |
| CMake 工程 | `gcc` | 核对生成器、工具链、配置和输出目录。有 Build Preset 时先用其引用的 Configure Preset 配置，再用 `cmake --build --preset` 构建。没有 Preset 时沿用工程的原生 CMake 配置和构建命令。生成器产生的 Makefile 随 CMake 入口处理。 |
| 原生 Makefile | `makefile` | 用脚本识别目标与变量，再选择兼容的 Make 和交叉工具链。 |
| 需要 `unify_builder` 的原生 EIDE 工程 | `eide` | 枚举工程配置，核对生成的构建参数。 |
| PlatformIO `platformio.ini` | `platformio` | 核对工程的 environment、board 和平台依赖。 |
| ESP-IDF `project.cmake` / `idf.py` | `esp-idf` | 核对 SDK 环境、芯片 target 和输出目录。 |

其他构建系统沿用工程文档和原生入口，核对同样的目标、日志和产物。多阶段请求按 [执行与结果交接](execute.md) 选择后续阶段的 Skill。

本机原生工具路径先运行 `workflow.py diagnose --json`。它按用户工具配置和工程 `mcustudio.json` 的 `tools`、环境变量、`PATH`、Windows 注册表和常见安装目录解析；Keil 支持 `MCU_UV4`、`KEIL_ROOT`、`KEIL_PATH`，IAR 支持 `MCU_BUILD_IAR`、`IAR_ROOT`、`EWARM_ROOT`。不要递归扫描整个磁盘查找 `UV4.exe` 或 `IarBuild.exe`；诊断仍找不到时立即停止，让用户提供完整路径，再用 `workflow.py tool --name <工具名> --path <完整路径> --json` 登记到工程 `mcustudio.json`，下次无需重查。

1. 用 `exec_command` 执行对应 Skill 的脚本或原生工具，可执行文件和参数分别传入。按 `read_skill` 返回的目录解析脚本路径，按工具链指南选择工作目录。会话权限决定是否需要确认。缺少工具或配置时说明具体缺项。
2. 检查命令回执中的退出码、超时状态、脚本返回的结果和原生日志。汇报实际工程入口与配置、首条编译或链接诊断、日志位置及本次确认生成或复用的产物。
3. 用户追问「刚才为什么失败」或「HEX 在哪里」时，先查当前会话的原工具回执。日志输出截断时，可按工具调用编号用 `read_output` 读取已保留的输出。重新构建按用户请求执行。
