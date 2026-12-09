# ESMC 2.0

查看[参数 JSON](parameters.json)。此版本有 1 个 profile，共 12 个结构化字段。

采用此版本时，从目标系列参考手册和 SDK 核对模式、值域和默认值，再绑定每个实例的 GPIO、NVIC、DMA 和时钟。

以下变化以 `1.0` 的源模板为对照。

- 新增字段 8 项。`MODE.ESMC_CS0_NCS`、`MODE.ESMC_CS1_NCS`、`MODE.ESMC_CS2_NCS`、`MODE.ESMC_CS3_NCS`、`MODE.ESMC_CS4_NCS`、`MODE.ESMC_CS5_NCS`、`Parameter.ChipSelectHighTime`、`Parameter.ChipSelectHoldTime`。
- 移除字段 4 项。`MODE.ESMC_SS0`、`MODE.ESMC_SS1`、`MODE.ESMC_SS2`、`MODE.ESMC_SS3`。
- 类型或选项等变化 2 项。`MODE.TransferFormat`、`Parameter.ClockMode`。


## 源模板

- `v3/ips/ESMC/ui/2.0.cjs`
