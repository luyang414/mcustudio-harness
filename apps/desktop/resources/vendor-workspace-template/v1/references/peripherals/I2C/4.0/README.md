# I2C 4.0

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 13 个结构化字段。

采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 新增字段 3 项。`Parameter.OwnAddress3`、`Parameter.TripleAddressMode`、`Parameter.TypeAcknowledge`。
- 类型或选项等变化 6 项。`Parameter.ClockSpeed`、`Parameter.DualAddressMode`、`Parameter.DutyCycle`、`Parameter.GeneralCallMode`、`Parameter.I2CSpeedMode`、`Parameter.OwnAddress2`。

3 处动态条件、控件或需复核的初值见[复核清单](review.json)。

## 源模板

- `v3/ips/I2C/ui/4.0.cjs`
