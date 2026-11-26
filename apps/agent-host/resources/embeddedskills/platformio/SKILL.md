---
name: platformio
description: >-
  Operate PlatformIO MCU projects that contain platformio.ini. Parse environments and boards; build, clean,
  upload, and discover serial devices; or flash/debug, attach, and capture crash scenes with PlatformIO/GDB.
  Do not use for non-PlatformIO projects; use the matching build or probe Skill.
metadata:
  keywords: "PlatformIO,platformio.ini,构建,上传,串口,GDB,调试,板卡,环境"
---

# PlatformIO 工程

选择 PlatformIO Core 的 `pio` / `platformio` 可执行文件。Windows 可用 `Get-Command pio,platformio`，也可使用 PlatformIO 已有的 `.platformio/penv/Scripts/pio.exe`。POSIX 通常为 `.platformio/penv/bin/pio`。使用隔离环境中的安装时也可用该环境的 `python -m platformio`。用 `--version` 记录版本，避免切换到另一套 Core 或 package 缓存。缺少依赖时报告当前缺项，PlatformIO 构建或调试可能按项目设置下载平台包和库。

将选定的 PlatformIO Core 可执行路径传给 command。每行是一个 args 数组。用实际项目目录和环境名替换占位符。

~~~json
["--version"]
["project", "config", "-d", "<项目目录>", "--json-output"]
["run", "-d", "<项目目录>", "-e", "<环境名>", "-j", "4"]
["run", "-d", "<项目目录>", "-e", "<环境名>", "-t", "clean"]
["project", "metadata", "-d", "<项目目录>", "-e", "<环境名>", "--json-output"]
~~~

- 在有效配置中确认 `[env:<name>]`、`default_envs`、`board`、`platform`、`framework`、`build_dir` 及继承项。指定单个 `-e`。根据工程选择环境，避免省略后构建多个环境。需要重建时清理成功后再运行构建。用 `-v` 获取详细日志。
- 默认产物目录为 `.pio/build/<env>`，遵循有效的 `build_dir` 或 `PLATFORMIO_BUILD_DIR` 覆盖值。用构建日志确认当前环境输出的 ELF、上传镜像和附属文件。支持该命令的 Core 可用 `project metadata` 查看选定环境的 `prog_path`。它会运行项目构建系统生成元数据，适用与构建相同的权限。已有产物盘点可直接查看有效目录，标记为当前文件而非新构建结果。
- 记录工程、环境、板卡、原生退出码、日志和实际产物路径。退出码非零时按日志报告选项、包依赖、编译器或链接器的首个错误。退出码为 0 时核对所请求的环境及输出文件。

上传、探针选择、下载调试、附加和崩溃采集见 [设备操作](references/device.md)。
