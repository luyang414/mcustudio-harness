---
name: mcu-project-puya
description: 普冉 MCU 工程模板。用于按模板支持组合新建项目，或在既有生成工程中接入外设，确认实例命名、回调归属和构建入口。
---

# 普冉工程模板

- 按模板清单 `supports[]` 确认系列、完整料号、封装、库类型、工具链和 SDK 版本。
- 从绑定的系列知识包读取工程参数和 SDK。启动文件、链接配置、编译宏、内存和 Pack 依所选组合确定。
- 新建时由应用对空工程目录调用 `project-generate/1` 的 `plan → create → verify`。创建前确认目录和工具链。
- 生成到 `Core/INC`、`Core/SRC`、`Drivers` 和对应的 IDE 入口。时钟与 GPIO 初始化位于 `rcc.c`、`gpio.c`，其他基础初始化依系列而定。HAL 工程还包含 HAL 配置头和公共 MSP。
## 既有模板工程布局

新增外设实例或改动回调前，读取[普冉工程约定](ide/project/AGENTS.md)，核对实例入口、HAL/LL 初始化链和共享资源归属。新建工程将同一份约定写入工程根目录。已有工程以其自身约定和当前 SDK 为准。

外设接入流程读 `firmware-workflow` 的 `references/peripheral-integration.md`。
