# 会话内执行构建

> 脚本入口是 `scripts/workflow.py`（相对 `read_skill` 返回的 workflow 目录），不是 skill 根目录的 `workflow.py`；先跑 `python -B <workflow-dir>/scripts/workflow.py diagnose --workspace . --json`，需要完整环境与推荐时再跑 `recommend`。

从当前工作区和会话选择识别工程入口。用户指定工具链时只检查该类工程。用户只说「编译」时，读取工程文件和说明，核对入口及目标。存在多个可用入口或目标且会话中还未选定时，列出路径和配置，请用户选择。

`workflow.py plan`/`diagnose` 的工程发现只覆盖 Keil、CMake/GCC 和 EIDE；IAR、原生 Makefile、PlatformIO、ESP-IDF 直接按本表加载各自 Skill，不要把规划回执的「未发现工程」当成工程不存在。

| 工程入口 | 用 `read_skill` 加载 | 核对内容 |
| --- | --- | --- |
| Keil MDK `.uvprojx` / `.uvproj` | `keil` | 用脚本枚举 Target，核对 `UV4.exe` 的实际路径。Windows 默认安装常在 `%LOCALAPPDATA%\Keil_v5\UV4\UV4.exe`；先查本机配置和 PATH，找不到时用该路径或用户提供的路径。确认 Target 名（常见为 `Project`）和 `MDK-ARM/Output/*.hex` 产物。 |
| IAR EWARM `.ewp` | `iar` | 用脚本枚举 Configuration 并核对 IarBuild 路径，再运行匹配配置的原生命令。 |
| CMake 工程 | `gcc` | 核对生成器、工具链、配置和输出目录。配置成功后构建。工程指定 Build Preset 时按其引用的 Configure Preset 配置，再用原生 `cmake --build --preset` 保留 Build Preset 的设置。生成器产生的 Makefile 随 CMake 入口处理。 |
| 原生 Makefile | `makefile` | 用脚本识别目标与变量，再选择兼容的 Make 和交叉工具链。 |
| 需要 `unify_builder` 的原生 EIDE 工程 | `eide` | 枚举工程配置，核对生成的构建参数。 |

多阶段请求还要按 `SKILL.md` 的「选用 Skill」表加载 `pyocd`（烧录/调试）和 `serial`（串口验证）；不要用裸 pyserial 或临时脚本代替 `serial` Skill。

1. 用 `exec_command` 执行对应 Skill 的脚本或原生工具，可执行文件和参数分别传入。按 `read_skill` 返回的目录解析脚本路径，按工具链指南选择工作目录。会话权限决定是否需要确认。缺少工具或配置时说明具体缺项。
2. 检查命令回执中的退出码、超时状态、脚本返回的结果和原生日志。汇报实际工程入口与配置、首条编译或链接诊断、日志位置及本次确认生成或复用的产物。
3. 用户追问「刚才为什么失败」或「HEX 在哪里」时，先查当前会话的原工具回执。日志输出截断时，可按工具调用编号用 `read_output` 读取已保留的输出。重新构建按用户请求执行。
