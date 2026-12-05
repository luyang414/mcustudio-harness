---
name: iar
description: >-
  Use for IAR Embedded Workbench (EWARM) .ewp build configuration, IarBuild, and native C-SPY
  source debugging with CSpyBat, generated .xcl settings, and breakpoint capture. For other
  toolchains, GDB probe operations, or serial traffic, use their dedicated Skills.
metadata:
  keywords: "IAR,EWARM,ewp,IarBuild,Configuration,增量构建,编译,IAR调试,C-SPY,CSpyBat,xcl,源码断点"
---

# IAR Embedded Workbench

用 IAR 产物做源码断点、读变量或查看一处寄存器时，读取 `read_skill(name="iar", path="references/c-spy.md")`。核对目标 Configuration 和 IAR 生成的 C-SPY 设置。GDB 附加、仅烧录和串口采集按对应后端 Skill 执行。

## 构建

只查询 IarBuild 安装路径时，按第 2 步运行只读诊断并返回结果。

1. 用 `find_files(pattern="**/*.ewp")` 查找工作区内的工程。用户给的是 `.eww` 时，查看 workspace 中引用的 `.ewp` 并选定一个实际工程。用 Python 3.10+ 运行本 Skill 的 [scripts/iar_project.py](scripts/iar_project.py) 枚举 Configuration。下例的 `<Skill目录>` 取自 `read_skill(name="iar")` 回执的 `Directory`。
2. 用 `read_skill(name="firmware-workflow", path="references/session-build.md")` 执行诊断，从 `details.environment.native_tools.iarbuild` 读取完整路径。多套版本时，按工程所需版本和工具链选择并记录路径。找不到时请用户提供 `IarBuild.exe` 的完整路径，需要保存到当前工程时，按该指南以 `iarbuild` 登记。Linux 使用已安装且有许可证的 IAR Build Tools，用实际的 `iarbuild` 路径。
3. 以 `.ewp` 所在目录为 cwd，将可执行文件、工程路径和 Configuration 分别作为独立参数。选择准确名称，遇到多个候选时先取得选择。下方命令数组的首项为 command，其余为 args。用实际 Configuration 替换 Debug Trace。

~~~json
["python", "-B", "<Skill目录>/scripts/iar_project.py", "<工程文件>"]
["<IarBuild>", "<工程文件>", "-make", "Debug Trace", "-log", "all"]
["<IarBuild>", "<工程文件>", "-build", "Debug Trace", "-log", "all"]
["<IarBuild>", "<工程文件>", "-clean", "Debug Trace", "-log", "all"]
["python", "-B", "<Skill目录>/scripts/iar_project.py", "<工程文件>", "--configuration", "Debug Trace"]
~~~

`-make` 增量构建，`-build` 完整重建，`-clean` 只清理。按请求选一条，保留原生退出码和日志。若当前版本帮助支持 `-parallel N`，可为构建指定并行数。进程返回 0 且日志没有错误时记录构建成功和警告。非零时记录原生码及首条实际错误，例如许可证、工程格式版本或编译出错。命令未能启动时报告所选路径和启动错误。

检查脚本只读，输出 JSON 或在输入、XML 读取失败时以 2 退出并写 stderr。它解析选定配置的 `General/ExePath`，展开 `$PROJ_DIR$`，列出该目录顶层现存的 `artifact_candidates`，也保留无法解析的路径提示。路径缺失、有自定义变量或产物共享目录时，从对应 Configuration 的 linker、输出转换或 post-build 设置和构建日志定位实际产物。执行前后记录目标文件的路径及哈希或时间，结合日志确认产物归属，增量构建可复用已有产物。仅做产物盘点时返回候选文件，不推断本次构建结果。
