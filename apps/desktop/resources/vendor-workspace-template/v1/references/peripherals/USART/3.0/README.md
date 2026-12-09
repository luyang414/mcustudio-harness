# USART 3.0

[参数文件](parameters.json) 在 1.0 的模式基础上补充智能卡超时、块长度、重试次数、数据反相、TX/RX 交换和 MSB 优先。带卡时钟时，`Prescaler` 用 1–31 的整数表达。时钟参数放在同步模式或带卡时钟的模式下。

SmartCard 下的停止位选项 `1`、`2` 在 CJS 中隐藏，JSON 用 `disabledWhen` 保存这条规则。复验用 `TimeOutEnable=Enable` 检查超时值范围 0–16777215，再切到异步模式检查超时参数是否退出。检查同步和带卡时钟模式的 CK 引脚。
