# 会话内执行构建

从当前工作区和会话选择识别工程入口。用户指定工具链时只检查该类工程。用户只说「编译」时，读取工程文件和说明，核对入口及目标。存在多个可用入口或目标且会话中还未选定时，列出路径和配置，请用户选择。

需要排查工程入口或确认本机工具路径时，取本次 `read_skill` 对 `firmware-workflow` 返回的 `Directory`，在该目录下拼接 `scripts/workflow.py`。内置脚本从 Skill 回执定位，`find_files` 和 `list_files` 用于工程内的文件与目录。

在工程根用 `exec_command` 执行。把 `<Directory>` 替换为回执里的实际目录，脚本的完整路径作为一个参数传入。

```json
{"command":"python","args":["-B","<Directory>/scripts/workflow.py","diagnose","--workspace",".","--json"],"cwd":"."}
```

Host 提供已存在的用户级工具配置路径时，在 `args` 中追加 `--tool-config` 和该路径，各占一个参数。从回执的 `details.environment.native_tools` 读取所需工具键对应的完整路径。其他诊断选项和适用范围见 [规划与诊断命令](../README.md)。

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

`diagnose` 按用户工具配置和工程 `mcustudio.json` 的 `tools`、环境变量、`PATH`、Windows 注册表和常见安装目录解析；Keil 支持 `MCU_UV4`、`KEIL_ROOT`、`KEIL_PATH`，IAR 支持 `MCU_BUILD_IAR`、`IAR_ROOT`、`EWARM_ROOT`。诊断仍找不到工具时，请用户提供完整路径。需要把已确认路径登记到当前工程时，用同一个 `Directory` 下的脚本写入 `mcustudio.json`，下次可复用。工具名使用诊断输出里的键，例如 `uv4` 或 `iarbuild`。

~~~json
{"command":"python","args":["-B","<Directory>/scripts/workflow.py","tool","--workspace",".","--name","<工具名>","--path","<完整路径>","--json"],"cwd":"."}
~~~

1. 用 `exec_command` 执行对应 Skill 的脚本或原生工具，可执行文件和参数分别传入。按 `read_skill` 返回的目录解析脚本路径，按工具链指南选择工作目录。重复执行同一 IAR、Keil 或 CMake 构建时，沿用实际工具路径、工作目录、参数和时限，由 Host 决定是否需要再次确认。缺少工具或配置时说明具体缺项。
2. 检查命令回执中的退出码、超时状态、脚本返回的结果和原生日志。汇报实际工程入口与配置、首条编译或链接诊断、日志位置及本次确认生成或复用的产物。
3. 用户追问「刚才为什么失败」或「HEX 在哪里」时，先查当前会话的原工具回执。日志输出截断时，可按工具调用编号用 `read_output` 读取已保留的输出。重新构建按用户请求执行。
