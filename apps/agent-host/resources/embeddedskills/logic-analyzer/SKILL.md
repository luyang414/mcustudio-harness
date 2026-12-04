---
name: logic-analyzer
description: Capture digital channels with Saleae Logic 2, export raw CSV, or generate I2C, SPI, UART, and CAN decode tables with the built-in analyzers. Use can for transceiving CAN frames through a CAN adapter. Do not use for oscilloscope, analog voltage, or VISA instrument control; use instrument-control. Do not use for serial console interaction; use serial.
metadata:
  keywords: "Saleae,Logic 2,逻辑分析仪,数字通道,I2C,SPI,UART,CAN 解码,CSV,信号采集,协议解码,I2C 解码"
---

# Saleae 数字信号采集

需要 Python 3.10+ 和 `logic2-automation>=1.0.11,<2`。在本机启动 Logic 2 并开启 Automation，默认端口为 10430。示例中的 `<skill-dir>` 取自 `read_skill(name="logic-analyzer")` 回执的 `Directory`。用工程目录作为工作目录，将脚本的绝对路径作为独立参数传给 Python。 [采集脚本](scripts/saleae_capture.py)

~~~powershell
python -B "<skill-dir>/scripts/saleae_capture.py" devices
python -B "<skill-dir>/scripts/saleae_capture.py" capture --device '<id from devices>' --channels 0-7 --sample-rate 10000000 --duration 2 --output-dir ./bench-capture --save-sal --decode 'i2c:scl=0,sda=1' --decode 'spi:clk=2,mosi=3,cs=4,mode=0' --decode 'uart:rx=5,baud=115200' --decode 'can:rx=6,baud=500000'
~~~

按实际接线设置通道映射，选择该设备在这些通道下支持的数字采样率。定时采集观测所接通道的信号。使用 Logic 2 模拟设备时，在子命令前显式添加 `--include-simulation`。设备 ID 使用枚举结果中的原值。只采集原始数据时省略 `--decode`。

| 解码器 | 通道和参数 |
|---|---|
| `i2c` | 指定 `scl` 和 `sda`。 |
| `spi` | 指定 `clk`，并在 `mosi` 与 `miso` 中至少选一个。连接了片选时指定 `cs`。可选的 `mode` 通过模式 0–3 设置 CPOL 与 CPHA。 |
| `uart` | 指定 `rx`。`baud` 默认 115200，帧格式和极性使用分析器默认值。 |
| `can-bus` | 指定 `rx`。`baud` 默认 500000，使用兼容的逻辑电平信号，例如收发器的 RXD。 |

每次采集在现有父目录下指定一个新输出目录。Logic 2 写入 `digital.csv`、每个解码器对应的一个 CSV，以及可选的 `capture.sal`。导出成功时也可能只有表头。JSON 列出已核对的文件和实际分析器配置。如果当前 Logic 2 不支持某个解码器或配置，脚本保留原始采集数据，报告失败的解码器并以非零值退出。运行 `python -B -m unittest discover -s tests` 可执行离线模拟测试。

[Logic 2 Automation API 文档](https://saleae.github.io/logic2-automation/automation.html)
