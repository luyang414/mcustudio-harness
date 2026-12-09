# TIM F415

查看[参数 JSON](parameters.json)。此版本有 3 个 profile，共 21 个结构化字段。
源模板加载上下文为 `PY32F415`。
采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。
差异包含本次选用的计数器子型。

- 新增字段 78 项。`advanced_tim1_8/MODE.ActiveBreakInput2`、`advanced_tim1_8/MODE.Channel5`、`advanced_tim1_8/MODE.Channel6`、`advanced_tim1_8/Parameter.BreakStateConfig.BreakFilter`、`advanced_tim1_8/Parameter.BreakStateConfig.BreakSourceConfiguration.BreakComp3Input`、`advanced_tim1_8/Parameter.BreakStateConfig.BreakSourceConfiguration.BreakComp3InputPolarity`、`advanced_tim1_8/Parameter.BreakStateConfig2.BreakFilter2`、`advanced_tim1_8/Parameter.BreakStateConfig2.BreakPolarity2`、`advanced_tim1_8/Parameter.BreakStateConfig2.BreakSourceConfiguration2.BreakAFMode2`、`advanced_tim1_8/Parameter.BreakStateConfig2.BreakSourceConfiguration2.BreakComp1Input2`、`advanced_tim1_8/Parameter.BreakStateConfig2.BreakSourceConfiguration2.BreakComp1InputPolarity2`、`advanced_tim1_8/Parameter.BreakStateConfig2.BreakSourceConfiguration2.BreakComp2Input2` 等。
- 移除字段 159 项。`general_tim14/MODE.Activated`、`general_tim14/MODE.Channel1`、`general_tim14/MODE.OnePulseMode`、`general_tim14/Parameter.Channel1_Dynamic.Channel1_CHIdleState`、`general_tim14/Parameter.Channel1_Dynamic.Channel1_CHNIdleState`、`general_tim14/Parameter.Channel1_Dynamic.Channel1_CHNPolarity`、`general_tim14/Parameter.Channel1_Dynamic.Channel1_CHPolarity`、`general_tim14/Parameter.Channel1_Dynamic.Channel1_FastMode`、`general_tim14/Parameter.Channel1_Dynamic.Channel1_ICSelection`、`general_tim14/Parameter.Channel1_Dynamic.Channel1_InputFilter`、`general_tim14/Parameter.Channel1_Dynamic.Channel1_Mode_Forced`、`general_tim14/Parameter.Channel1_Dynamic.Channel1_Mode_OC` 等。
- 类型或选项等变化 5 项。`advanced_tim1_8/MODE.Channel4`、`advanced_tim1_8/MODE.SlaveMode`、`advanced_tim1_8/Parameter.ClearInput.ClearInputSource`、`general_tim2_3/MODE.SlaveMode`、`general_tim2_3/Parameter.ClearInput.ClearInputSource`。

311 处动态条件、控件或需复核的初值见[复核清单](review.json)。

## 源模板

- `v3/ips/TIM/ui/F415/advanced_tim1_8.cjs`
- `v3/ips/TIM/ui/F415/basic_tim6_7.cjs`
- `v3/ips/TIM/ui/F415/general_tim2_3.cjs`
