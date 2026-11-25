---
name: makefile
description: >-
  构建以 GNU Makefile 为入口的嵌入式项目。选择 make 可执行文件、规则目标、交叉工具链和变量，
  执行构建、清理、重建并定位固件产物。适用于 GNUmakefile、Makefile、makefile 或显式 .mk 入口。
  CMake 生成器产出的 Makefile 交给项目 CMake 流程；其它构建入口的工程改用对应构建 Skill；只做串口收发用串口 Skill。
---

# GNU Make 固件构建

1. 先确认项目实际以 GNU make 为入口。生成器在 CMake 构建目录中生成的 Makefile 交给项目的 CMake 流程。
2. 用 Python 3.10+ 运行本 Skill 的 [scripts/makefile_inspect.py](scripts/makefile_inspect.py)，输入实际源码目录或指定的 makefile。目录按 GNU make 的顺序查找 `GNUmakefile`、`makefile`、`Makefile`。输出 JSON 提供 `targets`、原始 `assignments` 和 `includes` 提示。它不执行 make、不展开变量或 include，也不计算条件，实际目标和变量须查阅项目说明及包含的文件。文件无法读取或找不到入口时返回 2。GNU make 即使使用 `-n` 或 `-q` 也会求值且可能执行命令，应按项目命令对待。
3. Windows 可用 `Get-Command make,gmake,mingw32-make` 找候选，其他系统可用 `command -v make` 或 `command -v gmake`。用实际可执行文件的 `--version` 确认 GNU Make。按工程选择兼容的 shell（例如 MSYS2 的 POSIX shell）和编译器，通过 PATH 或工程支持的变量供给并记录实际编译器路径、版本和覆盖值。变量名以项目为准，例如 `CROSS_COMPILE` 可能是前缀而 `CC` 是可执行文件。检查继承的 `MAKEFLAGS` 和 `MAKEFILES` 是否改变目标、选项或规则。

下列每行的首项是 command，其余为 args。按项目选择目标和变量覆盖。省略目标时会执行项目默认规则，先确认其作用。

~~~json
["<Python>", "-B", "<Skill目录>/scripts/makefile_inspect.py", "<Makefile>"]
["<GNU Make>", "--version"]
["<GNU Make>", "-C", "<源码目录>", "-f", "<Makefile>", "-j", "4", "CROSS_COMPILE=arm-none-eabi-", "all"]
["<GNU Make>", "-C", "<源码目录>", "-f", "<Makefile>", "CROSS_COMPILE=arm-none-eabi-", "clean"]
~~~

重建时先单独运行清理，成功后再运行构建，两个阶段使用一致的变量和输出目录。详尽日志开关如 `V=1` 取决于工程。保留每阶段的退出码和首条实际诊断，0 表示规则成功，GNU make 通常以 2 报告错误，`-q` 专用的 1 表示目标需要更新。工具启动失败时报告可执行文件和 cwd。

从实际链接、转换命令或选定目标的输出变量确认产物目录，可用 `rg --files --no-ignore "$out" -g '*.elf' -g '*.axf' -g '*.hex' -g '*.bin' -g '*.map'` 盘点。用目标、覆盖变量、日志、路径和文件哈希关联产物。已有文件可能来自另一个目标或旧构建，构建失败后保留诊断并标记这些文件为历史候选。
