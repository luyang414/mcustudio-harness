# RTC 7.0

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 9 个结构化字段。

采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 新增字段 58 项。`MODE.AlarmA`、`MODE.AlarmB`、`MODE.AlarmIT`、`MODE.Calibration`、`MODE.ReferenceClockDetection`、`MODE.Tamper1`、`MODE.TamperIT`、`MODE.Timestamp`、`MODE.TimestampIT`、`MODE.WakeUp`、`MODE.WakeUpIT`、`Parameter.AlarmA_Configuration.AlarmA_DateWeekDay` 等。
- 移除字段 5 项。`MODE.ActivateAlarm`、`MODE.OutputSelection`、`Parameter.AlarmConfiguration.AlarmTime`、`Parameter.CalendarTimeConfiguration.CalendarTime`、`Parameter.CalendarTimeConfiguration.DataFormat`。
- 类型或选项等变化 2 项。`MODE.ActivateCalendar`、`Parameter.General.AsynchronousPredividerValue`。

52 处动态条件、控件或需复核的初值见[复核清单](review.json)。

## 源模板

- `v3/ips/RTC/ui/7.0.cjs`
