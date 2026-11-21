# 配置模型

先确定外设实例，再从用户意图整理参数提议。区分固定事实、用户选值、工程生效值和 SDK 映射。同一信号可能有多个适用候选，提议里引用实际选定的路由。

`hardware_config` 用于 USART 的硬件配置判定，`sdk_mapping` 用于同时核对当前 SDK 的映射。只查路由与封装时可选 `pin_routing`，受支持的 ADC 单次采样用 `adc_sampling`。当前 Host 的 `assess` 必填 `assessment_scope: "package"`。沿用 `context` 回执的 `assessment_profile`、`context_ref` 和 `instance_ref`。切换 Profile 时重新取得上下文。

USART 异步双向轮询的 `proposal` 形状如下。复用 `facts/pins` 返回的路由 ID、选择器键值和 GPIO 要求引用。示例中的波特率、过采样与 GPIO 值要按用户目标和适用证据替换。

```json
{
  "mode": "asynchronous",
  "baud_rate_bps": 115200,
  "data_bits": 8,
  "parity": "none",
  "stop_bits": 1,
  "direction": "tx_rx",
  "flow_control": "none",
  "oversampling": 16,
  "transfer": { "tx": { "method": "polling" }, "rx": { "method": "polling" } },
  "route_refs": { "tx": "example:tx-route", "rx": "example:rx-route" },
  "route_selections": { "example:tx-selector": 1, "example:rx-selector": 1 },
  "gpio": {
    "example:tx-pad": {
      "requirement_ref": "example:tx-gpio",
      "values": { "gpio.mode": "alternate", "gpio.output_type": "push_pull", "gpio.pull": "none", "gpio.speed": "low" }
    },
    "example:rx-pad": {
      "requirement_ref": "example:rx-gpio",
      "values": { "gpio.mode": "alternate", "gpio.output_type": "push_pull", "gpio.pull": "none", "gpio.speed": "low" }
    }
  }
}
```

宿主提供有来源的波特率容差。`assessment_input_missing` 时说明需要补充的工程输入。已取得的脚位和候选路由仍可报告，配置结论按缺证处理。
