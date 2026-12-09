# PWR 3.0

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 13 个结构化字段。

采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 新增字段 11 项。`Parameter.Bias.BiasCurrentSource`、`Parameter.Bias.BiasCurrentValue`、`Parameter.PVDParameter.Mode`、`Parameter.PVDParameter.PVDFilter`、`Parameter.PVDParameter.PVDLevel`、`Parameter.PVDParameter.PVDSource`、`Parameter.StopMode.FlashDelay`、`Parameter.StopMode.LPVoltSelection`、`Parameter.StopMode.RegulatorSwitchDelay`、`Parameter.StopMode.SramRetentionVolt`、`Parameter.StopMode.WakeUpHsiEnableTime`。
- 移除字段 20 项。`MODE.WakeUp.WAKEUP1`、`MODE.WakeUp.WAKEUP10`、`MODE.WakeUp.WAKEUP2`、`MODE.WakeUp.WAKEUP3`、`MODE.WakeUp.WAKEUP4`、`MODE.WakeUp.WAKEUP5`、`MODE.WakeUp.WAKEUP6`、`MODE.WakeUp.WAKEUP7`、`MODE.WakeUp.WAKEUP8`、`MODE.WakeUp.WAKEUP9`、`Parameter.PVDParameter.PVD_Filter`、`Parameter.PVDParameter.PVD_Level` 等。


## 源模板

- `v3/ips/PWR/ui/3.0.cjs`
