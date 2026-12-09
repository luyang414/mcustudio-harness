# PWM 3.0

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 9 个结构化字段。

采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 移除字段 10 项。`MODE.ActiveBreakInput`、`MODE.ClockSource`、`Parameter.BreakOutputConfig.AutomaticOutputState`、`Parameter.BreakOutputConfig.DeadTime`、`Parameter.BreakOutputConfig.LockConfiguration`、`Parameter.BreakStateConfig.BreakPolarity`、`Parameter.BreakStateConfig.BreakState`、`Parameter.Clock.ClockFilter`、`Parameter.Clock.ClockPolarity`、`Parameter.Clock.ClockPrescaler`。
- 类型或选项等变化 2 项。`MODE.Channel1`、`MODE.Channel2`。

28 处动态条件、控件或需复核的初值见[复核清单](review.json)。

## 源模板

- `v3/ips/PWM/ui/3.0/ui.cjs`
