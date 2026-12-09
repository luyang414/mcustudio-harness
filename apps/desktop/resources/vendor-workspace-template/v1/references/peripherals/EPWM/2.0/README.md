# EPWM 2.0

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 68 个结构化字段。

采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 新增字段 143 项。`MODE.OutputMode`、`MODE.SyncSource1`、`MODE.SyncSource2`、`MODE.TripSource1`、`MODE.TripSource2`、`MODE.TripSource3`、`MODE.XBarSource10`、`MODE.XBarSource11`、`MODE.XBarSource12`、`MODE.XBarSource13`、`MODE.XBarSource14`、`MODE.XBarSource4` 等。
- 移除字段 63 项。`MODE.Enable`、`Parameter.ADCTrigger.ADCTEnable`、`Parameter.ADCTrigger.SOCSource`、`Parameter.ADCTrigger.SOCType`、`Parameter.AdvancedTrip.AdvDCA1ActionAD`、`Parameter.AdvancedTrip.AdvDCA1ActionAU`、`Parameter.AdvancedTrip.AdvDCA2ActionAD`、`Parameter.AdvancedTrip.AdvDCA2ActionAU`、`Parameter.AdvancedTrip.AdvDCB1ActionBD`、`Parameter.AdvancedTrip.AdvDCB1ActionBU`、`Parameter.AdvancedTrip.AdvDCB2ActionBD`、`Parameter.AdvancedTrip.AdvDCB2ActionBU` 等。
- 类型或选项等变化 16 项。`Parameter.DeadBand.DBEnable`、`Parameter.DigitalCompare.DCBlankingEnable`、`Parameter.DigitalCompare.DCBlankingInvert`、`Parameter.DigitalCompare.DCBlankingLength`、`Parameter.DigitalCompare.DCBlankingOffset`、`Parameter.DigitalCompare.DCBlankingWindowStart`、`Parameter.DigitalCompare.DCEnable`、`Parameter.DigitalCompare.DCFilterEdgeCount`、`Parameter.DigitalCompare.DCFilterEdgeMode`、`Parameter.DigitalCompare.DCFilterEnable`、`Parameter.DigitalCompare.DCFilterSource`、`Parameter.DigitalCompare.DCGenerateAdcSoc` 等。

103 处动态条件、控件或需复核的初值见[复核清单](review.json)。

## 源模板

- `v3/ips/EPWM/ui/2.0.cjs`
