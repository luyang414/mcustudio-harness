# ADC 10.0

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 17 个结构化字段。
源模板加载上下文为 `PY32F005`。
采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 新增字段 22 项。`MODE.IN_OPA`、`Parameter.ADCSettings.EOCSelection`、`Parameter.ADCSettings.ExternalTrigConv`、`Parameter.ADCSettings.ExternalTrigConvEdge`、`Parameter.ADCSettings.LowPowerAutoWait`、`Parameter.ADCSettings.NbrOfConversion`、`Parameter.ADCSettings.Overrun`、`Parameter.ADCSettings.RegularRank1.RegularChannel1`、`Parameter.ADCSettings.RegularRank10.RegularChannel10`、`Parameter.ADCSettings.RegularRank11.RegularChannel11`、`Parameter.ADCSettings.RegularRank12.RegularChannel12`、`Parameter.ADCSettings.RegularRank13.RegularChannel13` 等。
- 移除字段 70 项。`MODE.EXTIConversionTrigger`、`MODE.IN14`、`MODE.IN15`、`MODE.IN16`、`MODE.IN17`、`MODE.IN18`、`MODE.IN19`、`MODE.IN20`、`MODE.IN21`、`MODE.IN22`、`MODE.IN23`、`MODE.IN24` 等。
- 类型或选项等变化 2 项。`Parameter.ADCSettings.VrefBuffer`、`Parameter.WatchDog.WatchdogMode`。

34 处动态条件、控件或需复核的初值见[复核清单](review.json)。

## 源模板

- `v3/ips/ADC/ui/10.0/ui.cjs`
