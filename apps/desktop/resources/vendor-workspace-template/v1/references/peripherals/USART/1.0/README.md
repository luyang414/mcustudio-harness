# USART 1.0

此 [参数文件](parameters.json) 对应 PY32F072E `kb-mcu-puya-py32f072e@0.1.40` 的 `1.0` profile。四个 USART 共用定义，USART3、USART4 通过实例级 `Mode` 覆盖表达各自的模式范围。选型时以实例和封装的实查结果为准。

- 异步查 TX/RX，同步另查 CK，单线使用物理 TX。RTS/CTS 按流控选值加入所需信号。
- 自动波特率有起始位和下降沿两档。SmartCard 会收窄字长、停止位和奇偶校验选项。
- 结合完整 USART 指南见普冉仓固定版本 对照 HAL/LL、IRQ 和 DMA 例程。

复验用异步 RX-only、同步 CK 及 SmartCard 的不合法停止位，另查 USART3/4 的共享 IRQ。

