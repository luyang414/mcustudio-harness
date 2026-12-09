# EPWM 3.0

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 6 个结构化字段。

采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 新增字段 20 项。`MODE.Unit1`、`MODE.Unit2`、`MODE.Unit3`、`MODE.Unit4`、`MODE.Unit5`、`MODE.Unit6`、`MODE.XbarPins.SyncSource1`、`MODE.XbarPins.SyncSource2`、`MODE.XbarPins.TripSource1`、`MODE.XbarPins.TripSource2`、`MODE.XbarPins.TripSource3`、`MODE.XbarPins.XBarSource10` 等。
- 移除字段 91 项。`MODE.Enable`、`Parameter.ADCTrigger.ADCTEnable`、`Parameter.ADCTrigger.SOCSource`、`Parameter.ADCTrigger.SOCType`、`Parameter.AdvancedTrip.AdvDCA1ActionAD`、`Parameter.AdvancedTrip.AdvDCA1ActionAU`、`Parameter.AdvancedTrip.AdvDCA2ActionAD`、`Parameter.AdvancedTrip.AdvDCA2ActionAU`、`Parameter.AdvancedTrip.AdvDCB1ActionBD`、`Parameter.AdvancedTrip.AdvDCB1ActionBU`、`Parameter.AdvancedTrip.AdvDCB2ActionBD`、`Parameter.AdvancedTrip.AdvDCB2ActionBU` 等。

14 处动态条件、控件或需复核的初值见[复核清单](review.json)。

## 源模板

- `v3/ips/EPWM/ui/3.0.cjs`
