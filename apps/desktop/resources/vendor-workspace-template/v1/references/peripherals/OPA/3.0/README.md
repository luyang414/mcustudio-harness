# OPA 3.0

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 5 个结构化字段。

采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 新增字段 4 项。`MODE.ExternalOutput`、`MODE.Mode`、`Parameter.BiasVoltage`、`Parameter.PgaGain`。
- 类型或选项等变化 1 项。`MODE.Activated`。


## 源模板

- `v3/ips/OPA/ui/3.0.cjs`
