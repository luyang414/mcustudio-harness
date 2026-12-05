# IAR C-SPY 批处理调试

用 Windows 上的 EWARM `CSpyBat.exe` 对所选工程做一次断点采集。启动可能下载固件、复位或暂停目标。仅附加、保留崩溃现场、单步长会话和实际波形测量各按用户意图选择相符的调试方式。

## 确认工程和调试配置

1. 用 `iar_project.py` 核对 `.ewp` 和 Configuration，从该配置的本轮构建回执确认带符号的 `.out`、`.elf` 或 `.axf`。从所选 EWARM 安装的 `common/bin` 定位 `CSpyBat.exe`，例如用 `firmware-workflow` 的 IarBuild 诊断定位同一安装。
2. 查工程 `settings/` 中 `<工程名>.<Configuration>.general.xcl` 和同名前缀的 `.driver.xcl`。IAR IDE 初始化 C-SPY 时生成这些文件，通常还会生成 `.cspy.bat` 或 `.cspy.ps1`。文件缺失或还指向旧机器时，在 IAR IDE 选对 Configuration 和 Debugger driver，再按授权初始化该配置以生成新文件。用 IAR 生成的启动脚本核对本机 `CSpyBat` 与参数顺序。每次启动前确认当前设备、驱动、探针、接口、下载和复位行为。`--jet_probe=cmsisdap` 是部分 EWARM 工程的实际设置，其他配置以本项目生成的文件为准。
3. 使用下例 `inspect` 得到本次配置和文件路径。它只读检查选定工程、配置、符号文件、原生工具路径和 `.xcl` 文件是否存在。用 `read_file` 阅读 `.xcl` 实际内容来核对硬件设置。保留工作区内的工程配置，检查遇到歧义时先明确目标和操作授权。

## 采集一次断点

在实际须观测的源码位置写一个小 `.mac`，先确认行号和局部变量作用域。用 `execUserSetup` 安装代码断点，断点动作通过 `__message` 在独立一行输出 `MCUSTUDIO_CSPY_HIT ` 后接数据。下例中的文件、行列和变量按实际工程替换。版本差异查当前 IAR 安装自带的《C-SPY Debugging Guide》。

```c
execUserSetup()
{
  __setCodeBreak("{tim.c}.82.3", 0, "1", "TRUE", "ReportDuty()");
}

ReportDuty()
{
  __message "MCUSTUDIO_CSPY_HIT percent=", percent:%d, " pulse=", pulse:%d, "\n";
}
```

先准备采集宏，再按会话构建规则完成当前源码的构建。下面每个数组的首项为 `exec_command.command`，其他项为 `args`。`<Skill目录>` 取自 `read_skill` 回执。路径相对于工作区命令的 `cwd` 或使用已确认的绝对路径。`run` 将已确认的符号文件传给 `--debug_file`，沿用所选配置的前端文件与后端文件。`--download` 表示本次动作已获用户授权可下载、复位或暂停。会话仍按权限规则处理设备写入确认。外层命令 `timeoutMs` 应比 `--timeout-ms` 至少多 20 秒。

```json
["python", "-B", "<Skill目录>/scripts/iar_debug.py", "inspect", "--project", "EWARM/Board.ewp", "--configuration", "Debug", "--debug-file", "EWARM/Debug/Exe/Board.out", "--cspybat", "C:/IAR/common/bin/CSpyBat.exe"]
["python", "-B", "<Skill目录>/scripts/iar_debug.py", "run", "--project", "EWARM/Board.ewp", "--configuration", "Debug", "--debug-file", "EWARM/Debug/Exe/Board.out", "--cspybat", "C:/IAR/common/bin/CSpyBat.exe", "--macro", "capture.mac", "--download", "--timeout-ms", "15000"]
```

## 读取回执

- `status: ok` 和 `details.observations` 表示抓到了断点宏输出。报告具体位置、实际变量值和本次覆盖的检查。板上采集需确认工程配置连接的是物理目标。烧录结果以原生下载日志为准，PWM 实际波形以示波器或逻辑分析仪为准。
- `debug_timeout` 包括原生打印 `Execution time limit exceeded` 但退出为 0 的情况。`breakpoint_not_observed` 表示退出时缺少观测，先检查断点是否落在可执行行、符号与固件是否配对、断点条件和采集时间窗口。`details.stdout`、`details.stderr` 和可用的 `details.returncode` 用于定位连接、加载和执行失败。
- 用完清理本次新增的临时宏，保留原先存在的工程设置和本次结果。
