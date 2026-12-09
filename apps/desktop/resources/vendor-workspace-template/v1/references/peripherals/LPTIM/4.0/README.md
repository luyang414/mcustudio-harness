# LPTIM 4.0

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 1 个结构化字段。

采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 新增字段 11 项。`MODE.ExternalTrigger`、`MODE.LPTIMMode`、`MODE.Waveform`、`Parameter.Clock.ClockPolarity`、`Parameter.Clock.ClockPrescaler`、`Parameter.Clock.ClockSampleTime`、`Parameter.Output.OutputPolarity`、`Parameter.Preload.UpdateMode`、`Parameter.Trigger.ActiveEdge`、`Parameter.Trigger.SampleTime`、`Parameter.Trigger.TriggerSource`。
- 移除字段 3 项。`MODE.Activated`、`Parameter.ClockPrescaler`、`Parameter.UpdateMode`。

10 处动态条件、控件或需复核的初值见[复核清单](review.json)。

## 源模板

- `v3/ips/LPTIM/ui/4.0.cjs`
