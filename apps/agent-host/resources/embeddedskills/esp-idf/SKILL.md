---
name: esp-idf
description: >-
  Build native Espressif ESP-IDF projects. Select the IDF installation, target, and build directory; use
  idf.py to build, clean, flash over serial, or erase; monitor logs; and debug with OpenOCD/GDB. Do not use
  for non-ESP-IDF projects; use the matching build or probe Skill.
metadata:
  keywords: "ESP-IDF,Espressif,idf.py,target,串口烧录,烧录,监视日志,OpenOCD,GDB"
---

# ESP-IDF 工程

1. 选择项目要求的 ESP-IDF 版本，在同一个已激活的 SDK shell 中运行相关命令。Windows 用该版本的 ESP-IDF Terminal 或在当前 PowerShell 执行 SDK 的 `export.ps1`。POSIX shell 用 `. /path/to/esp-idf/export.sh`。首次安装依赖及持续网络访问由当前授权决定。用 `idf.py --version` 确认。如果命令未注册，将当前 SDK 环境的 Python 与所选安装目录的 `tools/idf.py` 作为独立参数调用。错误时先检查 IDF Python 环境、`IDF_PATH`、CMake/Ninja 和目标工具链。
2. 选择导入 IDF `project.cmake` 的工程根目录、实际芯片 target（例如 `esp32c3`）和构建输出目录。核对 `sdkconfig` 的 `CONFIG_IDF_TARGET` 和工程约束。对于空白或需切换 target 的工程，用户明确需要时才用 `set-target`，它清理构建目录并用新目标重建配置，旧配置通常保存在 `sdkconfig.old`。保留已有配置时直接使用工程配置的目标。需要全清时，确认选中正确的输出目录并运行 `fullclean`，成功后另行运行 `build`。
3. 下列每行的首项是 command，其余是 args。使用与已激活 IDF 环境匹配的解释器及脚本，各阶段使用同一组路径。需要清理时使用 fullclean，保持同样的 -C 与 -B 参数。

~~~json
["<IDF Python>", "<SDK目录>/tools/idf.py", "-C", "<项目目录>", "-B", "<构建目录>", "set-target", "<芯片>"]
["<IDF Python>", "<SDK目录>/tools/idf.py", "-C", "<项目目录>", "-B", "<构建目录>", "build"]
["<Python>", "-B", "<Skill目录>/scripts/idf_artifacts.py", "--project-dir", "<项目目录>", "--build-dir", "<构建目录>", "--target", "<芯片>"]
~~~

使用本 Skill 的 [scripts/idf_artifacts.py](scripts/idf_artifacts.py) 只读盘点已生成的标准 flash 产物。Python 3.10+ 即可运行。它关联 `project_description.json` 和 `flasher_args.json` 中的项目、构建目录、target、ELF 及完整烧录映射，输出文件大小、SHA-256 和位置。路径错误、缺失文件、芯片不匹配或镜像重叠时退出 2 并写 stderr。RAM-only 或其他未生成标准 flash 映射的项目，从选定 build 的 `project_description.json` 和日志中单独取出实际 ELF 或其他输出。已有文件可能来自之前构建，须结合这次构建命令与日志。

保留原生退出码、配置和构建日志。0 表示 CLI 完成该动作，非零时报告发生在哪个阶段并引用首个根因。串口扫描、烧录、整片擦除、监视和 JTAG 操作见 [设备操作](references/device.md)。
