# stm32f0-openocd fixture

用于 `cases/openocd-open-failed.json` 的确定性诊断夹具。

- `workspace/`：复制到 trial 临时目录；包含 `.mcustudio/embeddedskills/config.json` 的 OpenOCD 连接参数。
- `tools.json`：受控执行器只允许 `openocd`；固定返回 `Error: open failed`、错误码 `adapter_open_failed`，退出码 1。
- `device.json`：模拟设备状态，仅用于报告，不启动真实硬件。

如果将来增加真实日志文件，应放在 `workspace/` 并作为 `evidence` 引用；不能依赖本机安装的 OpenOCD 或探针。
