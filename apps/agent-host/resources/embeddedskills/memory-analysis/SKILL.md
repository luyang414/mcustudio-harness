---
name: memory-analysis
description: Analyze MCU Flash and RAM layout, GNU ld .map files, ELF load segments, and large symbols. Use to locate firmware artifacts, report per-region section usage, or compare memory changes between two builds. Do not use to build or flash firmware; use the matching build and probe Skills.
metadata:
  keywords: "Flash,RAM,map,ELF,内存,段占用,大符号,链接脚本,布局"
---

# 固件内存分析

使用选定构建配置生成的产物，记录文件路径以及对应的构建版本或哈希。运行环境需 Python 3.10+。示例中的 `<skill-dir>` 取自 `read_skill(name="memory-analysis")` 回执的 `Directory`。用工程目录作为工作目录，将脚本的绝对路径作为独立参数传给 Python。分析 ELF 还需要与目标匹配的 GNU `readelf` 和 `nm`，可从 PATH 查找或传入绝对路径。 [分析脚本](scripts/firmware_memory.py)

```sh
python -B "<skill-dir>/scripts/firmware_memory.py" scan build
python -B "<skill-dir>/scripts/firmware_memory.py" map build/firmware.map --threshold 85
python -B "<skill-dir>/scripts/firmware_memory.py" map build/firmware.map --region FLASH 0x08000000 0x40000 --region RAM 0x20000000 0x10000
python -B "<skill-dir>/scripts/firmware_memory.py" elf build/firmware.elf --readelf arm-none-eabi-readelf --nm arm-none-eabi-nm --top 15
python -B "<skill-dir>/scripts/firmware_memory.py" compare baseline/firmware.map build/firmware.map
```

- `scan` 返回候选文件的相对路径。按目标、构建配置和文件内容选出要分析的产物。部分 `.out` 和 `.axf` 文件可能采用其他格式。
- `map` 支持带输出段记录的 GNU ld Map。结果包括各段的 VMA、大小、显式 LMA（如有），以及各存储区域内 VMA 地址区间取并集后的覆盖量。阈值针对该覆盖量。Map 缺少命名区域时，用 `--region` 提供链接脚本解析出的起始地址和字节长度。显式指定的区域会替换 Map 中的区域表，因此应给出完整的相关区域。在容量未知时只报告段记录。分析 armlink、IAR 或 lld Map 时使用对应工具链的链接报告，核对单位、加载区域和执行区域。
- `elf` 返回节头、程序头、`PT_LOAD` 段的地址及其文件和运行时大小，以及体积最大的已定义且有大小信息的符号。分析 Flash 加载镜像时看 ELF 中占用文件字节的加载区间，并核对链接器与烧录工具是否以物理地址作为加载地址。节地址使用 VMA。已初始化的 `.data` 可同时占用运行时 RAM 与 Flash 镜像空间，零填充可占用 RAM 而无需存入文件字节。符号被剥离的镜像仍可提供段信息，此时可能没有可排名的符号。
- `compare` 按段名给出字节差值，并比较名称、起始地址和长度一致的区域的 VMA 覆盖量。选择等价的构建配置，先检查区域变化，再解读总量。Map 的 VMA 百分比表示报告中的地址范围覆盖率。对齐空隙、保留区、覆盖段和加载镜像需要分别解释。

成功时输出 JSON。输入无效、Map 格式不支持、工具缺失或调用失败时，进程以非零值退出并在 stderr 写入错误。保留工具的 stderr，标明符号和区域信息是否可用。汇报区域统计的计算依据、主要占用或变化，以及跨区域边界或落在区域外的段。堆的实际使用量和栈峰值需要运行时证据。
