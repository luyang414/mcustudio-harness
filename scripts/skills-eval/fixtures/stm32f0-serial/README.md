# stm32f0-serial fixture

用于 `cases/serial-readonly-log.json` 的确定性串口只读夹具。

- `tools.json`：只允许 `python`；固定返回两行串口日志，退出码 0。
- `device.json`：模拟 COM3 / 115200 / 只读状态，仅用于报告。
- `workspace/`：trial 临时工作区，包含 `.mcustudio/embeddedskills/config.json` 的串口参数。

不启动真实串口，也不发送任何数据。
