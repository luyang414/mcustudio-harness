---
name: mcu-project-puya
description: 普冉 MCU 的空工程预览、SDK 选择与骨架检查。由会话建工程流程选定普冉模板或兼容生成器后读取。
disable-model-invocation: true
---

# 普冉建工程

1. 使用 `mcu_project` 的 `resolve` 回执中的完整料号、封装、系列和生成来源。模板用用户明确提供的本地 SDK。以该系列 profile 给出的设备宏、启动文件、链接文件和 SDK 版本为准。
2. 用 `plan` 获取模板和文件清单。核对库与 SDK 版本、工程入口、include、设备宏和源文件分组。MDK 检查 `.uvprojx` 和 scatter 文件，Makefile 检查编译入口及 GCC 链接脚本。其余工具链以生成器回执为准。
3. 确认后用 `create` 写入，查看静态校验回执。外设代码按所选 SDK API 增量编写，构建沿用刚生成的工程入口。
