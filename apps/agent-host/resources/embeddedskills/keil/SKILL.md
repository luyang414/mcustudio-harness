---
name: keil
description: >-
  Keil MDK build tool for scanning .uvprojx/.uvproj/.uvmpw projects, enumerating Targets, running
  build/rebuild/clean and parsing build logs, and returning artifact paths reusable by jlink/openocd. The
  flash subcommand is kept only as a compatibility entry. Use when the user mentions Keil, MDK, uVision,
  UV4, Target enumeration, ARMCC5 diagnostics such as #870-D, build, rebuild, clean, flash, or download firmware. For other build entries use
  the matching build Skill; use a probe Skill for flashing or debugging and a serial Skill for serial traffic.
metadata:
  keywords: "Keil,MDK,uVision,UV4,uvprojx,Target,编译,重建,清理,烧录,下载固件,flash,ARMCC5,#870-D,L6218E"
argument-hint: "[scan|targets|build|rebuild|clean|flash] ..."
---

# Keil MDK 工程构建

本 skill 提供 Keil MDK 工程的发现、Target 枚举、构建、重建、清理能力，并返回可供 `jlink/openocd` 继续使用的固件产物路径。`flash` 仅作为兼容入口保留。

## 运行依赖

Windows、Python 3.10+ 和 Keil MDK 的 UV4.exe。

## 配置

### 环境级配置（skill/config.json）

桌面使用已核对的 --uv4 参数或 PATH。长期安装路径可写入用户级工具配置的 tools.uv4，再由 workflow diagnose 查出实际路径。单独安装 Skill 时也可使用 Skill 目录的 config.json：

```json
{
  "uv4_exe": "C:\\Keil_v5\\UV4\\UV4.exe"
}
```

- `uv4_exe`：UV4.exe 完整路径。脚本依次读取 `--uv4`、Skill 配置、工程 `mcustudio.json` 的 `tools.uv4`、`MCU_UV4`/`KEIL_ROOT`/`KEIL_PATH`、PATH、Windows 注册表 `HKLM\SOFTWARE\WOW6432Node\Keil\Products\MDK` 的 `Path` 和常见安装目录；Windows 默认安装常在 `%LOCALAPPDATA%\Keil_v5\UV4\UV4.exe`。仍找不到时，用 `read_skill(name="firmware-workflow", path="references/session-build.md")` 执行诊断，从 `details.environment.native_tools.uv4` 读取完整路径。诊断缺失时请用户提供完整路径，再按该指南以 `uv4` 登记。
- 高风险动作按宿主权限模式处理：工作区逐次确认，只读不提供写入，完全权限不逐次审批；脚本不自行确认。

### 工程级配置（workspace/.embeddedskills/config.json）

工程级共享配置统一保存在工作区的 `.embeddedskills/config.json` 中：

```json
{
  "keil": {
    "project": "",
    "target": "",
    "log_dir": ".embeddedskills/build"
  }
}
```

- `project`：默认工程路径（相对 workspace），构建成功后会自动更新
- `target`：默认 Target 名称，构建成功后会自动更新
- `log_dir`：构建日志输出目录，默认 `.embeddedskills/build`

### 参数解析优先级

参数解析顺序（从高到低）：
1. CLI 显式参数
2. 工程级配置（.embeddedskills/config.json）
3. `.embeddedskills/state/keil.json`（上次构建记录）
4. 搜索/询问

工具路径依次读取 CLI、本机配置、工程 `mcustudio.json` 的 `tools`、环境变量、PATH、Windows 注册表和常见安装目录。

## 子命令

| 子命令 | 用途 | 风险 |
|--------|------|------|
| `scan` | 搜索当前目录下的 .uvprojx/.uvproj/.uvmpw 工程 | 低 |
| `targets` | 枚举工程中的 Target | 低 |
| `build` | 增量编译 | 中 |
| `rebuild` | 全量重建 | 中 |
| `clean` | 清理工程 | 高 |
| `flash` | 通过 Keil 烧录固件（兼容入口，优先建议使用 jlink/openocd） | 高 |

## 执行流程

1. 确认实际 UV4 可执行路径，并在需要时传 --uv4
2. 未指定子命令时默认执行 `scan`
3. 未提供工程路径时先执行 `scan` 搜索工程
4. 同时发现多个工程或多个 Target 时，列出选项让用户选择，绝不自动猜测
5. `build/rebuild/clean` 遵循宿主权限模式；脚本不自行确认
6. `build/rebuild` 成功后，尽量从工程配置中解析 `flash_file` / `debug_file` 等产物路径
7. `flash` 仅在最近一次构建成功时允许执行
8. 所有构建命令输出到日志文件后解析，返回结构化结果

## 脚本调用

示例中的 `<skill-dir>` 取自 `read_skill(name="keil")` 回执的 `Directory`。用工程目录作为工作目录，将脚本的绝对路径作为独立参数传给 Python。 两个执行脚本使用 Python 标准库。

### keil_project.py — 工程扫描与 Target 枚举

```bash
# 扫描工程
python -B "<skill-dir>/scripts/keil_project.py" scan --root <搜索目录> --json

# 枚举 Target
python -B "<skill-dir>/scripts/keil_project.py" targets --project <工程路径> --json
```

### keil_build.py — 构建 / 重建 / 清理 / 烧录

```bash
python -B "<skill-dir>/scripts/keil_build.py" <build|rebuild|clean|flash> \
  --uv4 <UV4路径> \
  --project <工程路径> \
  --target <TargetName> \
  --log-dir <日志目录> \
  --json
```

`rebuild` 额外支持 `--clean-first` 使用 `-cr` 而非 `-r`。

## 输出格式

所有脚本以 JSON 格式返回，基础字段为 `status`（ok/error）、`action`、`summary`、`details`，并可能附带 `context`、`artifacts`、`metrics`、`state`、`next_actions`、`timing`。

成功示例：
```json
{
  "status": "ok",
  "action": "build",
  "summary": "build 成功，errors=0 warnings=2",
  "details": {
    "project": "project.uvprojx",
    "target": "Debug",
    "log_file": ".build/project-Debug-build.log",
    "flash_file": "Objects/project.hex",
    "debug_file": "Objects/project.axf"
  },
  "metrics": { "errors": 0, "warnings": 2, "flash_bytes": 32768, "ram_bytes": 8192 }
}
```

错误示例：
```json
{
  "status": "error",
  "action": "flash",
  "error": { "code": "build_not_clean", "message": "最近一次构建存在错误，禁止继续烧录" }
}
```

## 核心规则

- 不修改工程配置文件（.uvprojx / .uvproj / .uvmpw / .uvoptx）
- `.uvproj`（旧版 MDK4 工程）与 `.uvprojx` 共用同一套 XML 结构（Target/TargetOption/TargetCommonOption），产物解析、Target 枚举、扫描均已支持两种后缀
- 不自动猜测工程路径或 Target，有歧义时必须询问用户
- 参数解析优先级详见上方"参数解析优先级"章节
- 构建成功后优先使用返回的 `flash_file` / `debug_file` 与 `jlink/openocd` 串联
- `flash` 前必须确认最近一次构建成功（errors == 0）
- `clean` 不在自动流程中隐式执行
- 构建失败时优先展示首个错误和日志文件路径
- 结果回显中始终包含工程名、Target 名、日志路径；若识别到产物路径也要回显

## 参考

遇到 `#870-D`、ARMCC5 字符串转义异常或 `L6218E` 未定义符号时，先读 [编译器诊断参考](references/compiler-notes.md) 取证，再判断修法。
