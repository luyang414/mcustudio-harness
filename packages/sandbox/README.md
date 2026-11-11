# @agent-desktop/sandbox

两层执行隔离：S1 策略层（受控写盘 + 命令白名单）与 S2a Windows ACL 写隔离。

## FileExecutor

- 只应用单文件 unified diff（context/add/remove；不匹配即失败，不做模糊匹配）；支持 CRLF 并保持原换行风格。
- 执行前按当前磁盘内容重算前置指纹：批准后文件被改 → `precondition-stale`，不写盘。
- 目标必须位于工作区内（realpath 规范化后判定）；写盘用 `*.mcu-tmp` + rename 原子替换。

## CommandExecutor

- 三模式逐调用传策略：`read-only` / `workspace-write`（默认）/ `danger-full-access`。
- `read-only` 在 ACL 不可用时直接拒绝，不退化为可写策略层。
- `danger-full-access` 需 `allowUnrestricted: true` + `dangerApproval` 通道，每次调用重新请求一次性批准。
- 命令白名单 + `shell:false`；拒绝 `..`、shell 元字符、内联求值（`-e`/`--eval`/`-p`）。绝对路径参数必须落在工作区内。
- 命令用构造时 `PATH` 快照解析成可信绝对路径（Windows 补 `.exe`，POSIX 校验执行位，相对路径拒绝）；审批把该路径写进批准票据，执行端直接消费票据、不再重新解析，降级路径也不会选中工作区同名程序。
- 超时整棵进程树终止；stdout/stderr 上限 64 KiB（可配）并标记 `truncated`。
- 子进程只拿到最小环境（PATH/SystemRoot/TEMP/TMP/COMSPEC），不继承宿主密钥。

Windows 上 `workspace-write` / `read-only` 走 ACL 后端（`src/win32/`）：

- `WRITE_RESTRICTED` 受限令牌 + 每工作区确定性能力 SID（`S-1-4-x-y`）+ 目录 DACL 授予 + Low 完整性标签 + `KILL_ON_JOB_CLOSE` Job；
- 能力 SID 的 ACE 是**常驻**的跨会话复用缓存；私有临时目录的 ACE 在 dispose 时撤销；
- Low 标签要求目录由当前用户拥有（或具备 WRITE_OWNER/SeRelabelPrivilege）。不满足时 `integrity: 'auto'` 显式降级为 DACL-only，`AclSandbox.enforcement.level = 'acl-partial'`，不静默跳过；
- `koffi` 是**可选** FFI 后端（懒加载，不在 package.json 声明依赖）。缺失时抛 `AclUnavailableError`，`CommandExecutor` 按 `allowDegraded` 决定降级或拒绝，并如实返回 `degraded` / `denied`。

`enforcement()` 返回 `{ mode, level, reasons }`；UI 与日志必须显示 `acl-partial` / `degraded` / `unrestricted`，不得宣称完整强制隔离。

边界：只限制写；读取、网络、进程可见性不受限；控制台隔离不可用。详见 `docs/security.md`。
