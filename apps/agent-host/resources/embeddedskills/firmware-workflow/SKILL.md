---
name: firmware-workflow
description: >-
  Guide embedded firmware work across boards, SDKs, and build systems. Use to create a firmware project,
  add or change peripheral code or device-side output, compile existing firmware, diagnose startup failures
  such as HardFault or OTA invalid header, or chain build, flash, debug, and verification steps.
  Use serial for host-side port monitoring, log capture, or sending bytes. Use embedded-product-planning
  for product requirements, hardware selection, or choosing the next development stage.
metadata:
  keywords: "固件,工程,新建工程,外设接入,外设代码生成,设备端串口输出,串口打印,波特率修改,固件日志,USART,UART初始化,GPIO,引脚复用,PWM输出,ADC采样,编译,构建,编译这个工程,烧录,下载,烧进去,调试,固件调试,断点,break main,崩溃,HardFault,bootloader,OTA,invalid header,crash scene,启动失败,探针,多阶段"
argument-hint: "[plan|diagnose|doctor|recommend] ..."
---

# 嵌入式固件工作流

1. **确定目标和验收范围。** 识别用户要创建工程、修改固件、执行工具还是排查问题。先利用已有会话、工程和设备证据，确定要处理的目标及可观察的结果。
2. **按任务读取指南，再执行。** 在会话工具中用 `read_skill` 打开所选 Skill 和相对路径。只读取当前步骤需要的资料。证据足够时直接推进。实际接线、接口参数或目标配置有歧义且会影响结果时，合并询问，给出基于工程的候选和推荐，等答复后再做相关改动。
3. **核对结果并收口。** 用工程实际入口和所选目标验证。串联多个阶段时，用上一阶段确认的结果推进。按用户要求分别汇报代码检查、构建、烧录和板上观测的证据。

涉及板级接线时，先查明本次使用的工具链、工程入口与目标，再用 `mcu_board` 读取对应绑定中的物理脚、网络和对端。需要 GPIO 或复用功能时，查当前会话锁定的 MCU 与封装知识包。缺少网表记录时保留未知。需要绑定时读 `altium-board-import`，现场跳线、外接串口和探针按实物核对。普通构建沿用原有工程入口。

| 当前任务 | 先读取 | 做到哪里 |
| --- | --- | --- |
| 新建工程或从模板开始 | MCU Studio 中用 [会话内新建工程](references/project-create.md)。其他工程按所选平台的 SDK 或模板入口。 | 核对工程骨架。请求包含功能时，再按对应指南接入和构建。 |
| 在固件中新增或修改外设行为，例如串口打印、PWM 输出和 ADC 采样 | [外设分析与接入](references/peripheral-integration.md) | 查工程和专项资料，确认工作时钟与外设配置，再增量接入、检查和验证。 |
| 只编译或构建 | [会话内执行构建](references/session-build.md) | 核对工程入口、配置、原生日志和产物。 |
| 只检查环境、诊断项目或制定执行计划 | [规划与诊断命令](README.md) | 交付只读证据、候选或缺项。 |
| 烧录、串联多个阶段，或需要设备验证 | [执行与结果交接](references/execute.md) | 确认目标、产物和设备动作，按本轮授权执行，在失败或证据不足的阶段停下。 |
| 接续 IAR 构建做源码断点、读变量 | `read_skill(name="iar", path="references/c-spy.md")` | 用选定的 EWARM Configuration、符号文件和 C-SPY 设置采集。 |
| GDB 调试、附加、单步或采集崩溃现场 | [GDB 会话指南](references/gdb-sessions.md) | 按后端和目标状态选动作，保留现场与调试回执。 |
| 电脑端查看串口、抓日志或发数据 | 用 `read_skill` 加载 `serial` | 核对端口和帧参数，按任务读取或发送，并记录实际结果。 |
| 定义产品、选型或决定下一阶段 | 用 `read_skill` 加载 `embedded-product-planning` | 收敛当前阶段的问题和下一步。 |
