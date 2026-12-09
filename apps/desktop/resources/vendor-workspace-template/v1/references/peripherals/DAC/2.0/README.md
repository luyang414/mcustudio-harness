# DAC 2.0

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 7 个结构化字段。

采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 新增字段 2 项。`MODE.OutputSelect1`、`Parameter.Out1Configuration.VrefSrc1`。
- 移除字段 7 项。`MODE.Enable1`、`MODE.Enable2`、`Parameter.Out2Configuration.MaximumTriangleAmplitude2`、`Parameter.Out2Configuration.NoiseAmplitude2`、`Parameter.Out2Configuration.OutputBuffer2`、`Parameter.Out2Configuration.Trigger2`、`Parameter.Out2Configuration.WaveGenerationMode2`。
- 类型或选项等变化 5 项。`Parameter.Out1Configuration.MaximumTriangleAmplitude1`、`Parameter.Out1Configuration.NoiseAmplitude1`、`Parameter.Out1Configuration.OutputBuffer1`、`Parameter.Out1Configuration.Trigger1`、`Parameter.Out1Configuration.WaveGenerationMode1`。


## 源模板

- `v3/ips/DAC/ui/2.0.cjs`
