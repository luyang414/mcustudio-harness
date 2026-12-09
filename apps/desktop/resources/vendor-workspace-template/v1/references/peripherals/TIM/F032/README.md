# TIM F032

查看[参数 JSON](parameters.json)。此版本有 5 个 profile，共 36 个结构化字段。
源模板加载上下文为 `PY32F032`。
采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。
差异包含本次选用的计数器子型。

- 新增字段 121 项。`advanced_tim1_8/MODE.Channel5`、`advanced_tim1_8/MODE.Channel6`、`advanced_tim1_8/Parameter.Channel1_Dynamic.Channel1_RemapForTIM1`、`advanced_tim1_8/Parameter.Channel1_Dynamic.Channel1_RemapForTIM10`、`advanced_tim1_8/Parameter.Channel1_Dynamic.Channel1_RemapForTIM11`、`advanced_tim1_8/Parameter.Channel1_Dynamic.Channel1_RemapForTIM13`、`advanced_tim1_8/Parameter.Channel1_Dynamic.Channel1_RemapForTIM15`、`advanced_tim1_8/Parameter.Channel1_Dynamic.Channel1_RemapForTIM16`、`advanced_tim1_8/Parameter.Channel1_Dynamic.Channel1_RemapForTIM17`、`advanced_tim1_8/Parameter.Channel1_Dynamic.Channel1_RemapForTIM18`、`advanced_tim1_8/Parameter.Channel1_Dynamic.Channel1_RemapForTIM19`、`advanced_tim1_8/Parameter.Channel1_Dynamic.Channel1_RemapForTIM2` 等。
- 移除字段 10 项。`basic_tim6_7/MODE.Activated`、`basic_tim6_7/MODE.OnePulseMode`、`basic_tim6_7/Parameter.CounterSettings.AutoReloadPreload`、`basic_tim6_7/Parameter.CounterSettings.CounterMode`、`basic_tim6_7/Parameter.CounterSettings.CounterPeriod`、`basic_tim6_7/Parameter.CounterSettings.Prescaler`、`basic_tim6_7/Parameter.TriggerOutput.TriggerEventSelection`、`general_tim15/Parameter.Clock.ClockFilter`、`general_tim15/Parameter.Clock.ClockPolarity`、`general_tim15/Parameter.Clock.ClockPrescaler`。
- 类型或选项等变化 31 项。`advanced_tim1_8/MODE.Channel1`、`advanced_tim1_8/MODE.Channel2`、`advanced_tim1_8/MODE.Channel3`、`advanced_tim1_8/MODE.Channel4`、`advanced_tim1_8/MODE.ClockSource`、`advanced_tim1_8/MODE.SlaveMode`、`advanced_tim1_8/MODE.TriggerSource`、`advanced_tim1_8/MODE.UseETRAsClearingSource`、`advanced_tim1_8/Parameter.Clock.ClockFilter`、`advanced_tim1_8/Parameter.Clock.ClockPolarity`、`advanced_tim1_8/Parameter.Clock.ClockPrescaler`、`advanced_tim1_8/Parameter.CounterSettings.RepetitionCounter` 等。

488 处动态条件、控件或需复核的初值见[复核清单](review.json)。

## 源模板

- `v3/ips/TIM/ui/F032/advanced_tim1_8.cjs`
- `v3/ips/TIM/ui/F032/general_tim14.cjs`
- `v3/ips/TIM/ui/F032/general_tim15.cjs`
- `v3/ips/TIM/ui/F032/general_tim16_17.cjs`
- `v3/ips/TIM/ui/F032/general_tim2_3.cjs`
