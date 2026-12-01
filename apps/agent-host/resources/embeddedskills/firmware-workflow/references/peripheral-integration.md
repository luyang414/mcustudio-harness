# 外设接入后的工程检查

为已有 Studio 布局的 MDK 工程新增或调整外设时，先确认实际料号、封装、SDK、工程库和目标。根据该系列知识包的代码接入指南与 SDK 写增量改动，并检查改动中涉及的 RCC、GPIO、DMA 和 IRQ。一个外设类型共用一对源文件和头文件，各实例保留自己的初始化入口。默认沿用工程库，用户需要时按外设组选择 HAL 或 LL。

1. 修改已有源码和当前构建目标，保留用户代码、共享 IRQ 分派和时基。
2. 用 `read_skill` 返回的 `firmware-workflow` 目录定位下列脚本，经 `exec_command` 运行。传入本次涉及的外设入口、其他变更文件和用到的 SDK 驱动。
3. 修正 `error`。对于 `warning`，核对实际宏、构建分支、资源初始化顺序和中断分派。再按[构建指南](session-build.md)用同一目标原生编译链接。需要确认通信、采样或波形时，按任务做板上验证。

```console
python -B <skill-dir>/scripts/check_peripheral.py --workspace . --project MDK-ARM/example.uvprojx --target example --module usart:Studio_USART1_Init --hal-config Core/INC/py32f072e_hal_conf.h --hal-module HAL_UART_MODULE_ENABLED --driver Drivers/PY32F072E_HAL_Driver/Src/py32f072e_hal_uart.c
```

- `--module <文件名>:<初始化函数>` 可重复，检查 `Core/SRC/<文件名>.c`、`Core/INC/<文件名>.h`、`main.c` 的 include 和直接初始化调用。同一外设组可传入多个实例。只改其他文件时，用 `--changed <文件>` 指定改动。
- 只传工程与目标时，脚本会扫描 `Core/SRC`，提示漏登记的 C 源文件，包括只有回调的文件。另检查参与构建的 Core 代码中可见的外部 IRQ 定义与直接的 `HAL_NVIC_EnableIRQ(X_IRQn)` 或 CMSIS `NVIC_EnableIRQ(X_IRQn)` 调用。向量名以当前目标启用的 ARMASM startup 的 `__Vectors` 至 `__Vectors_End` 间的 `DCD` 为准；缺少明确向量表或成对调用时提示核对。
- 已识别的 DMA 初始化依赖会检查 `main()` 是否先直接调用 `Studio_DMA_Init()`。首版识别实例初始化中的常见 HAL/LL DMA 配置调用，以及 HAL MSP 内按 `handle->Instance == 外设实例` 分支的调用。宏、间接调用和运行时分支需要结合源码核对。仅分配 DMA 通道时按实际传输方式决定是否启用 DMA IRQ。
- `--changed`、`--driver` 可重复。显式指定的源文件须存在、登记在选定目标且参与构建；改动源码同时检查模板占位符。
- HAL 用 `--hal-config` 和可重复的 `--hal-module` 提供预期模块开关。LL 列出所需驱动源。普冉 F072E 调用 `LL_TIM_Init` 等完整 LL 驱动 API 时，在当前目标定义 `USE_FULL_LL_DRIVER`。HAL 工程混用 LL 时同时保留 `USE_HAL_DRIVER`。检查路径相对于工程根。
- 默认输出 JSON。`details` 包含目标与诊断，诊断带严重级别、规则、文件和可定位时的行号。退出码 `0` 为 `ok` 或 `needs_review`，`1` 为检查发现错误，`2` 为输入或工程文件无效。

脚本只读，适用于标准 `Core/SRC`、`Core/INC` 布局和明确的 C 接入写法。同目录另有 EWARM `.ewp` 时，按 IAR 所选配置单独登记新增源文件与驱动，再用 IAR 验证。复杂宏和运行时分支按实际构建入口核对，硬件行为由板测验证。
