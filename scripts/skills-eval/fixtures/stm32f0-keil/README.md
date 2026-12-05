# stm32f0-keil fixture

用于 `cases/keil-l6236e.json` 的确定性 Keil 构建错误夹具。

- `tools.json`：只允许 `python`；固定返回 `L6236E: No section matches selector`、错误码 `l6236e`，退出码 1。
- `device.json`：模拟目标、构建入口和 scatter 文件，仅用于报告。
- `workspace/`：trial 临时工作区，包含 `.mcustudio/embeddedskills/config.json` 的 Keil 工程参数。

不启动真实 UV4，也不烧录目标。
