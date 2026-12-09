# DAC 5.0

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 12 个结构化字段。

采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 新增字段 14 项。`Parameter.Out1Configuration.ConnectOnChipPeripheral1`、`Parameter.Out1Configuration.OutputMode1`、`Parameter.Out1Configuration.OutputSelect1`、`Parameter.Out1Configuration.RampResetData1`、`Parameter.Out1Configuration.RampStepData1`、`Parameter.Out1Configuration.TriggerStep1`、`Parameter.Out1Configuration.VrefSelect1`、`Parameter.Out2Configuration.ConnectOnChipPeripheral2`、`Parameter.Out2Configuration.OutputMode2`、`Parameter.Out2Configuration.OutputSelect2`、`Parameter.Out2Configuration.RampResetData2`、`Parameter.Out2Configuration.RampStepData2` 等。
- 移除字段 2 项。`Parameter.Out1Configuration.OutputBuffer1`、`Parameter.Out2Configuration.OutputBuffer2`。
- 类型或选项等变化 6 项。`MODE.Enable1`、`MODE.Enable2`、`Parameter.Out1Configuration.Trigger1`、`Parameter.Out1Configuration.WaveGenerationMode1`、`Parameter.Out2Configuration.Trigger2`、`Parameter.Out2Configuration.WaveGenerationMode2`。

12 处动态条件、控件或需复核的初值见[复核清单](review.json)。

## 源模板

- `v3/ips/DAC/ui/5.0.cjs`
