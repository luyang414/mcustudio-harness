# @agent-desktop/sandbox

S1 最小受限执行器：受控写盘 + 受限命令。**策略层，不是操作系统沙箱**；S2a 才提供 ACL 隔离。

## FileExecutor

- 只应用单文件 unified diff（context/add/remove；不匹配即失败，不做模糊匹配）；支持 CRLF 并保持原换行风格。
- 执行前按当前磁盘内容重算前置指纹：批准后文件被改 → `precondition-stale`，不写盘。
- 目标必须位于工作区内；写盘用 `*.mcu-tmp` + rename 原子替换。

## CommandExecutor

- 命令白名单 + `shell:false`；拒绝 `..`、shell 元字符、内联求值（`-e`/`--eval`/`-p`）。
- 超时 SIGKILL；stdout/stderr 上限 64 KiB（可配）并标记 `truncated`。
- 最小 env（PATH/SystemRoot/TEMP/TMP），cwd 固定在工作区。

边界：白名单内的脚本仍可读写任意路径；真正的文件系统/网络隔离依赖 S2a ACL。
