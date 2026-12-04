---
name: instrument-control
description: Enumerate VISA instruments, send and receive SCPI messages, and save waveform samples or screenshots from instruments such as oscilloscopes over VISA. Do not use for serial or bus protocol debugging; use serial, net, or can.
metadata:
  keywords: "VISA,SCPI,示波器,波形,截屏,仪器,万用表"
---

# VISA 仪器与 SCPI

需要 Python 3.10+ 和 `PyVISA>=1.14,<2`。按连接类型选择已安装的厂商 VISA 运行时，或通过 `--backend @py` 使用 `pyvisa-py`。USB、串口和 GPIB 可能需要硬件驱动或额外的后端依赖。示例中的 `<skill-dir>` 取自 `read_skill(name="instrument-control")` 回执的 `Directory`。用工程目录作为工作目录，将脚本的绝对路径作为独立参数传给 Python。 [VISA 脚本](scripts/visa_tool.py)

~~~powershell
python -B "<skill-dir>/scripts/visa_tool.py" --backend '@py' list
python -B "<skill-dir>/scripts/visa_tool.py" --resource 'TCPIP0::192.0.2.20::INSTR' query '*IDN?'
python -B "<skill-dir>/scripts/visa_tool.py" --resource 'TCPIP0::192.0.2.20::INSTR' capture ':CURV?' ./wave.csv --setup ':DAT:ENC ASCII'
python -B "<skill-dir>/scripts/visa_tool.py" --resource 'TCPIP0::192.0.2.20::INSTR' screenshot ':DISP:DATA?' ./screen.png
~~~

波形导出和截图命令随仪器型号而异。先确认型号，再按编程手册选择信号源、采集模式、命令、编码和图像格式。每个参数传入一条 SCPI 消息。`query` 发送文本请求并读取响应，`write` 发送命令后不读响应，可能改变仪器设置或输出。每个 `--setup` 都在导出查询前写入一条命令，可重复传入。按仪器手册核对命令的影响，仅发送已获授权的消息。

按资源要求设置 `--timeout-ms`。文本会话可设置 `--read-term` 和 `--write-term`。ASRL 资源需要时用 `--baud` 设置波特率。导出波形 CSV 时，`--format ascii` 接收逗号分隔的数字样本。`i8`、`u8`、`i16le` 和 `i16be` 读取 IEEE 488.2 定长二进制块。CSV 列为 `sample_index,value`。二进制样本保留原始码值，根据仪器的比例和时序参数换算物理量与时间。

截图支持 PNG、BMP 和 JPEG，默认读取定长二进制块。仪器直接返回图像字节且 VISA 后端能标识消息结束时，使用 `--framing raw`。扩展名须与仪器返回的图像格式一致。每次导出在现有目录下指定一个新文件。JSON 返回产物路径及样本数或字节数。运行 `python -B -m unittest discover -s tests` 可执行离线模拟测试。

[PyVISA 文档](https://pyvisa.readthedocs.io/en/latest/)
