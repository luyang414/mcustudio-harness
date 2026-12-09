# LPUART 2.0

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 21 个结构化字段。

采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 新增字段 3 项。`Parameter.AdvancedParameters.FifoMode`、`Parameter.AdvancedParameters.RxfifoThreshold`、`Parameter.AdvancedParameters.TxfifoThreshold`。

2 处动态条件、控件或需复核的初值见[复核清单](review.json)。

## 源模板

- `v3/ips/LPUART/ui/2.0.cjs`
