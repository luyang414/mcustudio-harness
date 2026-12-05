---
name: terminal-session
description: Agent terminal tool that independently provides SSH, serial, and local process access. Use for remote commands, SSH host configuration, probing, transfer, tunnels, and persistent multi-turn sessions over any backend. Do not use for project builds or MCU flashing; use a build or probe Skill.
metadata:
  keywords: "终端,SSH,串口,本地进程,远程命令,隧道,持续会话,shell"
argument-hint: "[exec|start|list|status|send|read|stop|attach|serial|ssh] ..."
---

# Terminal

统一入口为 `python -B "<skill-dir>/scripts/terminal.py" [--workspace DIR] [--json] ...`。支持 Windows 和 Linux，Python 3.10+。SSH 功能需要 OpenSSH，串口功能需要 pyserial，本地进程只用 Python 标准库。

示例中的 `<skill-dir>` 取自 `read_skill(name="terminal-session")` 回执的 `Directory`。用工程目录作为工作目录，将脚本的绝对路径作为独立参数传给 Python。

| 任务 | 命令 |
| --- | --- |
| 单次命令 | `exec ssh ALIAS COMMAND`、`exec local -- PROGRAM ARG...` |
| 持续会话 | `start ssh ALIAS`、`start serial --port PORT`、`start local -- PROGRAM ARG...` |
| 管理会话 | `list`、`status NAME`、`send NAME DATA`、`read NAME`、`stop NAME`、`attach NAME` |
| 串口 | `serial scan`，串口会话支持参数、Hex 和日志 |
| SSH 配套 | `ssh hosts list/find/resolve/show/add`、`ssh probe`、`ssh upload/download`、`ssh tunnel start/status/stop` |

持续操作先用 `start --name` 创建会话。交替使用 `send` 和 `read --timeout 秒`，根据返回结果决定下一步。命令行按需选用 `--hex` 和 `--eol lf|cr|crlf|none`。用 `--log FILE` 显式记录收到的数据。完成后执行 `stop NAME`。串口会话独占物理端口。前台行模式使用 `attach`。

通过 MCU Studio 的 `exec_command` 启动持续本地进程时，用 `start local --name NAME --keep-alive -- PROGRAM ARG...` 并设置 `run_in_background=true`。用另一次调用检查 `status NAME`，再执行 `send` 和 `read`。完成后执行 `stop NAME`，收集原后台 Job 的退出结果。

SSH 使用 OpenSSH Host 别名和密钥认证。遇到未知主机密钥时，默认保留验证失败，只有显式 `--accept-new-host-key` 才接受新密钥。写 SSH 配置使用明确的 `hosts add`，隧道使用 `ssh tunnel start`。探测只运行内置命令。

JSON 模式返回 `status`、`action`、`summary`、`details`，失败附带 `error.code` 和 `error.message`，同时返回非零退出码。会话状态保存在工作区 `.mcustudio/embeddedskills/state/terminal.json`。

更多参数与用法见 [README](README.md)，随包提供 [本机配置示例](config.example.json)。
