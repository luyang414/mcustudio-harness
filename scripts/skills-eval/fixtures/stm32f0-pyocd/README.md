# stm32f0-pyocd fixture

用于 `cases/pyocd-32k-recall.json` 的确定性 CMSIS-DAP 夹具。

- `tools.json`：只允许 `python`，且 argv 必须包含 `pyocd_tool.py`；固定返回一个模拟探针，退出码 0。
- `device.json`：模拟 CMSIS-DAP / PY32F072xB 状态，仅用于报告。
- `workspace/`：trial 临时工作区，包含 `.mcustudio/embeddedskills/config.json` 的 pyOCD 参数。

不启动真实探针，也不烧录或擦除。
