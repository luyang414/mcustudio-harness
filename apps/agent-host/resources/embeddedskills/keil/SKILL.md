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

将 Host 提供的工具配置路径通过 `--tool-config` 传给 Workflow 诊断和 Keil 执行。单独使用 Keil 时，可使用 Skill 目录的 `config.json`，或用 `--config` 指定该平面配置文件。

```json
{
  "uv4_exe": "C:\\Keil_v5\\UV4\\UV4.exe"
}
```

- `uv4_exe` 保存 Skill 本机的 UV4.exe 完整路径。执行按 `--uv4`、`--tool-config` 的 `tools.uv4`、Skill 本机的 `uv4_exe`、工程 `mcustudio.json.tools.uv4`、自动发现的顺序取值。显式值不可用时先修正对应字段。执行回执的 `details.uv4` 和 `context.parameter_sources.uv4` 分别给出实际路径和来源。
- 高风险动作按宿主权限模式处理：工作区逐次确认，只读不提供写入，完全权限不逐次审批；脚本不自行确认。

### 工程级配置（workspace/.mcustudio/embeddedskills/config.json）

工程级共享配置统一保存在工作区的 `.mcustudio/embeddedskills/config.json` 中：

```json
{
  "keil": {
    "project": "",
    "target": "",
    "log_dir": ".mcustudio/embeddedskills/build"
  }
}
```

- `project`：默认工程路径（相对 workspace），构建成功后会自动更新
- `target`：默认 Target 名称，构建成功后会自动更新
- `log_dir`：构建日志输出目录，默认 `.mcustudio/embeddedskills/build`

### 参数解析优先级

参数解析顺序（从高到低）：
1. CLI 显式参数
2. 工程级配置（.mcustudio/embeddedskills/config.json）
3. `.mcustudio/embeddedskills/state/keil.json`（上次构建记录）
4. 搜索/询问

需要确认自动发现或登记安装路径时，用 `read_skill(name="firmware-workflow", path="references/session-build.md")` 找到诊断入口。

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
6. 从本次结构化回执的 `artifacts` 取得经过校验的 `flash_file` / `debug_file`。每次 UV4 调用记录独立日志，产物哈希在 `details.artifact_sha256`
7. `flash` 按子工程和 Target 检查最近一次构建及当前输入和产物指纹。使用 `.uvmpw` 的工程先选具体 `.uvprojx` 或 `.uvproj` 和 Target，再用同一选择构建和烧录
8. 若 `details.artifact_unverified` 为 true，报告构建状态及产物证据缺口。需要继续时，对具体子工程和 Target 执行 `rebuild` 后核对新回执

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
    "log_file": ".build/project-build-c9d8c2a6b12e4c33a76662072d51c80e.log",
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
  "error": { "code": "build_not_clean", "message": "无法验证此工程和 Target 的最近构建产物。请先执行 build 或 rebuild" }
}
```

## 核心规则

- 不修改工程配置文件（.uvprojx / .uvproj / .uvmpw / .uvoptx）
- `.uvproj`（旧版 MDK4 工程）与 `.uvprojx` 共用同一套 XML 结构（Target/TargetOption/TargetCommonOption），产物解析、Target 枚举、扫描均已支持两种后缀
- 不自动猜测工程路径或 Target，有歧义时必须询问用户
- 参数解析优先级详见上方"参数解析优先级"章节
- 将本次回执已验证的 `flash_file` / `debug_file` 交给 `jlink/openocd`
- 构建失败或中断、完成清理或产物指纹变化后，先对所选目标建立新的构建记录
- `clean` 不在自动流程中隐式执行
- 构建失败时优先展示首个错误和日志文件路径
- 结果回显中始终包含工程名、Target 名、日志路径；若识别到产物路径也要回显

## 参考

遇到 `#870-D`、ARMCC5 字符串转义异常或 `L6218E` 未定义符号时，先读 [编译器诊断参考](references/compiler-notes.md) 取证，再判断修法。
