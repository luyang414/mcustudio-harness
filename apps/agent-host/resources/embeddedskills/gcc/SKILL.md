---
name: gcc
description: >-
  GCC embedded build tool (CMake + arm-none-eabi-gcc) for scanning CMake embedded projects, listing
  presets, configuring, building, rebuilding, cleaning, and analyzing ELF size. Use when the user mentions
  GCC, arm-none-eabi, CMake embedded builds, Ninja, ELF size, arm-gcc, cross-compilation, cmake --build, or
  cmake --preset. For non-CMake projects use the matching build Skill; use a probe Skill for flashing or
  debugging and a serial Skill for serial traffic.
metadata:
  keywords: "GCC,arm-none-eabi,CMake,Ninja,ELF 大小,arm-gcc,交叉编译,cmake --build,cmake --preset,编译"
argument-hint: "[scan|presets|configure|build|rebuild|clean|size] ..."
---

# GCC 嵌入式工程构建

本 skill 提供基于 CMake + arm-none-eabi-gcc 的嵌入式工程发现、preset 枚举、配置生成、增量编译、全量重建、清理和 ELF 大小分析能力。

范围说明：当前仅支持 **CMake 型** GCC 嵌入式工程，不覆盖纯 `Makefile` 工程。

## 运行依赖

Windows 或 Linux，Python 3.10+、CMake、工程的生成器与 ARM GCC 工具链。

## 配置

### 环境级配置（skill/config.json）

本机 `config.json` 可选。需要固定工具路径时参考 [配置模板](config.example.json)。

```json
{
  "cmake_exe": "cmake",
  "toolchain_prefix": "arm-none-eabi-",
  "toolchain_path": ""
}
```

- `cmake_exe`：cmake 可执行文件路径，默认从 PATH 查找
- `toolchain_prefix`：工具链前缀，默认 `arm-none-eabi-`，用于定位 size 等工具
- `toolchain_path`：工具链 bin 目录，为空时从 PATH 查找
- 高风险动作按宿主权限模式处理：工作区逐次确认，只读不提供写入，完全权限不逐次审批；脚本不自行确认。

### 工程级配置（workspace/.mcustudio/embeddedskills/config.json）

工程级共享配置统一保存在工作区的 `.mcustudio/embeddedskills/config.json` 中：

```json
{
  "gcc": {
    "project": "",
    "preset": "",
    "log_dir": ".mcustudio/embeddedskills/build"
  }
}
```

- `project`：默认工程路径（相对 workspace），构建成功后会自动更新
- `preset`：默认 CMake preset 名称，构建成功后会自动更新
- `log_dir`：构建日志输出目录，默认 `.mcustudio/embeddedskills/build`

### 参数解析优先级

参数解析顺序（从高到低）：
1. CLI 显式参数
2. 工程级配置（.mcustudio/embeddedskills/config.json）
3. .mcustudio/embeddedskills/state/gcc.json（上次构建记录）
4. 搜索/询问

工具路径依次读取 CLI、本机配置和 PATH。

冲突解决规则：同一参数存在多个来源时，以序号最小的来源为准；高序号来源仅在低序号来源未提供该参数时生效。例如：CLI 已指定 `--preset Debug`，则忽略 .mcustudio/embeddedskills/state/gcc.json 中记录的上次 preset。

## 子命令

| 子命令 | 用途 | 风险 |
|--------|------|------|
| `scan` | 搜索当前目录下的 CMake 嵌入式工程 | 低 |
| `presets` | 列出 CMakePresets.json 中的 configure/build preset | 低 |
| `configure` | 执行 `cmake --preset` 生成构建系统 | 中 |
| `build` | 增量编译 `cmake --build` | 中 |
| `rebuild` | 清理后全量重建 | 中 |
| `clean` | 清理构建目录 | 高 |
| `size` | 分析 ELF 文件大小（text/data/bss 和内存使用） | 低 |

## 执行流程

1. 配置或构建时，已知 CMake 路径可传 `--cmake`。省略时由脚本读取可选本机配置，再使用 `PATH` 中的 `cmake`。仍找不到时用 `read_skill(name="firmware-workflow", path="references/session-build.md")` 诊断。
2. 未提供有效子命令时默认执行 `scan`
3. 未提供工程路径时先执行 `scan` 搜索工程
4. 发现多个工程或多个 preset 时列出选项让用户选择，绝不自动猜测
5. `configure/build/rebuild/clean` 遵循宿主权限模式；脚本不自行确认
6. `build` 前自动检测是否已 configure，未配置时提示先执行 configure
7. `build/rebuild` 成功后返回 `elf_file`，供 `jlink/openocd` 继续使用
8. `size` 默认分析最近一次构建产物的 .elf 文件

### Windows Ninja 构建授权

在 Windows 的 `workspace-write` 会话中，先通过已选 Configure Preset 的 `generator`、已有 `CMakeCache.txt` 的 `CMAKE_GENERATOR` 或用户指定的生成器确认是否使用 Ninja（含 Ninja Multi-Config）。Ninja 启动子进程时依赖 Windows 管道，工作区隔离可能卡在 CMake 的编译器探测或实际构建。

确认使用 Ninja 后，向用户简要说明原因。对实际需要的配置和构建命令分别使用 `exec_command` 的 `sandboxMode: "danger-full-access"`，在 `justification` 中写明本次配置或构建及目标工程。重复执行同一配置或构建时，沿用已确认的命令、工作目录、参数和时限，由 Host 决定是否需要再次确认。用户拒绝、审批超时或取消时停止，汇报剩余步骤。若遇到已发生的隔离超时，先核对原回执与生成器，再走同一审批流程。检查工程、枚举 Preset 和查看构建结果沿用当前权限。

## 脚本调用

示例中的 `<skill-dir>` 取自 `read_skill(name="gcc")` 回执的 `Directory`。用工程目录作为工作目录，将脚本的绝对路径作为独立参数传给 Python。 三个执行脚本使用 Python 标准库。

### gcc_project.py — 工程扫描与 preset 枚举

```bash
# 扫描工程
python -B "<skill-dir>/scripts/gcc_project.py" scan --root <搜索目录> --json

# 列出 preset
python -B "<skill-dir>/scripts/gcc_project.py" presets --project <工程目录> --json
```

### gcc_build.py — 配置 / 编译 / 重建 / 清理

```bash
python -B "<skill-dir>/scripts/gcc_build.py" <configure|build|rebuild|clean> \
  --cmake <cmake路径> \
  --project <工程根目录> \
  --preset <preset名称> \
  --log-dir <日志目录> \
  --json
```

### gcc_size.py — ELF 大小分析

```bash
# 基本分析
python -B "<skill-dir>/scripts/gcc_size.py" analyze \
  --elf <elf文件路径> \
  --toolchain-prefix arm-none-eabi- \
  --linker-script <链接脚本路径> \
  --json

# 对比分析
python -B "<skill-dir>/scripts/gcc_size.py" compare \
  --elf <elf文件1> \
  --compare <elf文件2> \
  --toolchain-prefix arm-none-eabi- \
  --json
```

## 输出格式

所有脚本以 JSON 格式返回，基础字段为 `status`（ok/error）、`action`、`summary`、`details`，并可能附带 `context`、`artifacts`、`metrics`、`state`、`next_actions`、`timing`。

成功示例：
```json
{
  "status": "ok",
  "action": "build",
  "summary": "build 成功，errors=0 warnings=2",
  "details": { "project": "...", "preset": "Debug", "build_dir": "...", "elf_file": "...", "log_file": "..." },
  "metrics": { "errors": 0, "warnings": 2, "flash_bytes": 99328, "ram_bytes": 46080 }
}
```

错误示例：
```json
{
  "status": "error",
  "action": "build",
  "error": { "code": "not_configured", "message": "构建目录不存在，请先执行 configure" }
}
```

## 核心规则

- 不修改 CMakeLists.txt 或任何 CMake 配置文件
- 当前 skill 仅覆盖 CMake 型 GCC 工程，不对纯 Makefile 工程做识别和构建
- 不自动猜测工程路径或 preset，有歧义时必须询问用户
- 参数解析优先级为：工程参数：CLI 显式参数 > 工程级配置 > `.mcustudio/embeddedskills/state/gcc.json` > 搜索/询问
- `clean` 不在自动流程中隐式执行
- 构建失败时优先展示首个错误和日志文件路径
- 结果回显中始终包含工程名、preset 名、构建目录路径；构建成功时优先回显 `elf_file`
