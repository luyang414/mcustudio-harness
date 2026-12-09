# ADC 8.1

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 31 个结构化字段。
源模板加载上下文为 `PY32F420`。
采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 新增字段 126 项。`MODE.IN_BUF_OUT`、`MODE.IN_OPA4`、`MODE.IN_VREFBUF`、`Parameter.ADCInjectedConversionMode.ExternalTrigInjecConvEdge`、`Parameter.ADCInjectedConversionMode.InjectedRank1.InjectedOffsetNumber1`、`Parameter.ADCInjectedConversionMode.InjectedRank1.InjectedOffsetSaturation1`、`Parameter.ADCInjectedConversionMode.InjectedRank1.InjectedOffsetSign1`、`Parameter.ADCInjectedConversionMode.InjectedRank1.InjectedSingleDiff1`、`Parameter.ADCInjectedConversionMode.InjectedRank2.InjectedOffsetNumber2`、`Parameter.ADCInjectedConversionMode.InjectedRank2.InjectedOffsetSaturation2`、`Parameter.ADCInjectedConversionMode.InjectedRank2.InjectedOffsetSign2`、`Parameter.ADCInjectedConversionMode.InjectedRank2.InjectedSingleDiff2` 等。
- 移除字段 1 项。`MODE.IN_TS`。
- 类型或选项等变化 27 项。`Parameter.ADCInjectedConversionMode.ExternalTrigInjecConv`、`Parameter.ADCInjectedConversionMode.InjectedRank1.InjectedOffset1`、`Parameter.ADCInjectedConversionMode.InjectedRank1.InjectedSamplingTime1`、`Parameter.ADCInjectedConversionMode.InjectedRank2.InjectedOffset2`、`Parameter.ADCInjectedConversionMode.InjectedRank2.InjectedSamplingTime2`、`Parameter.ADCInjectedConversionMode.InjectedRank3.InjectedOffset3`、`Parameter.ADCInjectedConversionMode.InjectedRank3.InjectedSamplingTime3`、`Parameter.ADCInjectedConversionMode.InjectedRank4.InjectedOffset4`、`Parameter.ADCInjectedConversionMode.InjectedRank4.InjectedSamplingTime4`、`Parameter.ADCRegularConversionMode.ExternalTrigConv`、`Parameter.ADCRegularConversionMode.RegularRank1.RegularSamplingTime1`、`Parameter.ADCRegularConversionMode.RegularRank10.RegularSamplingTime10` 等。

193 处动态条件、控件或需复核的初值见[复核清单](review.json)。

## 源模板

- `v3/ips/ADC/ui/8.1/ui.cjs`
