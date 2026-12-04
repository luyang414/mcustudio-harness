# 设备串口 Shell

需要 Python 3.10+，并在该解释器环境中安装 `pyserial>=3.5,<4`。示例中的 `<skill-dir>` 取自 `read_skill(name="serial")` 回执的 `Directory`。用工程目录作为工作目录，将脚本的绝对路径作为独立参数传给 Python。用 `--port` 和 `--baud` 显式选择端口和波特率。默认使用 8N1 帧格式并关闭流控。打开串口可能改变 DTR 或 RTS 电平，使部分板卡复位。脚本在发送首条命令前会清空一次接收缓冲区。 [串口 Shell 脚本](../scripts/serial_shell.py)

~~~powershell
python -B "<skill-dir>/scripts/serial_shell.py" --port COM3 --baud 115200 --prompt 'board>\s*' run 'version'
python -B "<skill-dir>/scripts/serial_shell.py" --port COM3 --baud 115200 --newline crlf --prompt 'board>\s*' batch ./commands.txt
~~~

Shell 有已知提示符时使用 `--prompt`。正则表达式应匹配接收文本末尾的一段非空内容，按实际格式包含尾部空格或换行。省略提示符时，从收到首批字节开始等待，串口静默满 `--idle` 秒便结束本次接收。用 `--timeout` 设置响应时限，用 `--encoding` 设置设备文本编码。

批量模式使用同一连接，读取每行一条命令的 UTF-8 文件。空行及首个非空白字符为 `#` 的行会被忽略。脚本在打开端口前校验并编码整个批次，等上一条响应接收完成再发送下一条。超时、响应达到上限或 I/O 失败时停止。仅发送其目标影响已获授权的命令。提示符或静默间隔表示本次响应接收结束，从响应内容判断命令结果。失败后若命令可能已生效，检查目标状态后再决定是否重试。

脚本默认输出 JSON，也可显式传 --json。参数无效时返回 arguments 错误和退出码 2。`results` 按执行顺序排列，编号从 1 开始。提前停止时附错误信息。设备开启回显时，响应包含回显内容。运行 `python -B -m unittest discover -s tests` 可执行离线模拟测试。

[pySerial API 文档](https://pyserial.readthedocs.io/en/latest/pyserial_api.html)
