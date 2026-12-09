# LCD 2.0

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 56 个结构化字段。

采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 新增字段 11 项。`Parameter.AdvancedParameters.BlinkFrequency`、`Parameter.AdvancedParameters.CapDriveNumber`、`Parameter.AdvancedParameters.ComSegDriveType`、`Parameter.AdvancedParameters.DeadTime`、`Parameter.AdvancedParameters.FastChargeCycle`、`Parameter.AdvancedParameters.VoltageSource`、`Parameter.BasicParameters.BiasSelector`、`Parameter.BasicParameters.BiasSource`、`Parameter.BasicParameters.ContrastLevel`、`Parameter.BasicParameters.Mode`、`Parameter.BasicParameters.ScanFrequency`。
- 移除字段 6 项。`Parameter.BiasSelector`、`Parameter.BiasSource`、`Parameter.ContrastLevel`、`Parameter.Mode`、`Parameter.Mux`、`Parameter.ScanFrequency`。
- 类型或选项等变化 1 项。`MODE.DutySelection`。


## 源模板

- `v3/ips/LCD/ui/2.0.cjs`
