---
name: modbus
description: Read and write Modbus RTU or TCP registers and coils, probe a bounded range of unit IDs on a given endpoint, or poll a fixed number of times. Use to check a specific Modbus device or bench bus. Do not use for raw serial or network packet capture; use serial or net.
metadata:
  keywords: "Modbus,RTU,TCP,寄存器,线圈,单元 ID,轮询,台架,读写"
---

# Modbus RTU 与 TCP

需要 Python 3.10+ 和 `pymodbus>=3.11,<4`。RTU 还需要 `pyserial>=3.5,<4`，以及能控制总线收发方向的串口或 RS-485 适配器。示例中的 `<skill-dir>` 取自 `read_skill(name="modbus")` 回执的 `Directory`。用工程目录作为工作目录，将脚本的绝对路径作为独立参数传给 Python。 [Modbus 脚本](scripts/modbus_tool.py)

选定 RTU 串口和波特率，或 TCP 主机和端口。RTU 使用 8 个数据位，可用 `--parity` 和 `--stop-bits` 设置校验和停止位。TCP 默认端口为 502，采用标准 Modbus TCP 帧。RTU 单元 ID 为 1–247，TCP 为 1–255。按设备地址表使用从 0 起算的 PDU 地址，例如保持寄存器 40001 通常对应 `--address 0`。支持十进制和 `0x` 十六进制地址。

~~~powershell
python -B "<skill-dir>/scripts/modbus_tool.py" --rtu-port COM4 --baud 19200 --parity E read --unit 3 --table holding --address 0 --count 4
python -B "<skill-dir>/scripts/modbus_tool.py" --rtu-port COM4 --baud 19200 --parity E --timeout 0.3 scan --units 1-8 --table holding --address 0
python -B "<skill-dir>/scripts/modbus_tool.py" --tcp-host 192.0.2.10 monitor --unit 1 --table input --address 16 --samples 5 --interval 0.5
python -B "<skill-dir>/scripts/modbus_tool.py" --tcp-host 192.0.2.10 write --unit 1 --table coil --address 6 1 0
~~~

`read` 可选择 `holding`（保持寄存器）、`input`（输入寄存器）、`coil`（线圈）或 `discrete`（离散输入）。响应值为无符号 16 位整数或布尔值。`scan` 对区间内每个单元的同一数据表和地址读一次，包含两端，最多 32 个 ID。同一连接累计三次无响应后，脚本为下一个单元重新建立连接。打开 RTU 串口可能改变部分适配器的控制线电平。单元返回的 Modbus 异常也是响应证据，网关异常与无响应分别记录。`monitor` 对同一地址范围采样最多 100 次，请求超时与采样间隔合计预算为 300 秒。每个样本输出一行 JSON，最后输出状态记录。

`write` 修改选定的保持寄存器或线圈。仅传入获授权的单元、地址范围与值。脚本根据值的数量选用单项或多项写入功能，并核对协议应答。超时或应答不匹配时，设备状态仍不确定，重试前先检查目标。应答确认的是协议层请求。需要验证写入后的值时，另行读取。

运行 `python -B -m unittest discover -s tests` 可执行离线模拟测试。

[PyModbus 客户端 API](https://pymodbus.readthedocs.io/en/latest/source/client.html)
