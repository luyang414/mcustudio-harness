# 配置模型

先确定外设实例，再从用户意图整理参数提议。区分固定事实、用户选值、工程生效值和 SDK 映射。同一信号可能有多个适用候选，提议里引用实际选定的路由。

`hardware_config` 用于 USART 的硬件配置判定，`sdk_mapping` 用于同时核对当前 SDK 的映射。只查路由与封装时可选 `pin_routing`，受支持的 ADC 单次采样用 `adc_sampling`。后二者固定为 `package`。其他配置根据任务选择 `silicon`、`package`、`board` 或 `project`。引用 `context` 返回的同一 Profile，切换 Profile 时重新取得上下文。
