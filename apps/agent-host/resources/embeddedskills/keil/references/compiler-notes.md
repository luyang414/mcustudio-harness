# Keil MDK 编译器参考

## UV4.exe 命令行参数

| 参数 | 说明 |
|------|------|
| `-b <project>` | 增量编译 |
| `-r <project>` | 全量重建 |
| `-c <project>` | 清理 |
| `-cr <project>` | 先清理再重建 |
| `-f <project>` | 烧录（Flash Download） |
| `-t <target>` | 指定 Target 名称 |
| `-j0` | 不显示 UV4 GUI 窗口 |
| `-o <logfile>` | 输出日志到文件 |

## ERRORLEVEL 返回码

| 返回码 | 含义 |
|--------|------|
| 0 | 无错误，无警告 |
| 1 | 有警告 |
| 2 | 有错误 |
| 3 | 致命错误（license / 工程损坏等） |
| 11 | 无法打开工程文件 |
| 12 | 设备数据库缺失 |
| 13 | 写入错误 |
| 15 | UV4 访问错误（被占用等） |
| 20 | 未知错误 |

## 日志中常见摘要行格式

```
".\Objects\project.axf" - 0 Error(s), 3 Warning(s).
Program Size: Code=12345 RO-data=678 RW-data=90 ZI-data=1234
```

- **Flash 占用** = Code + RO-data + RW-data
- **RAM 占用** = RW-data + ZI-data

## 常见编译错误排查

| 错误类型 | 可能原因 |
|----------|----------|
| `error: #5: cannot open source input file` | 文件路径不存在或包含配置缺少 include 路径 |
| `Error: L6218E: Undefined symbol` | 查符号定义和声明，确认定义所在 `.c` 或库已加入并启用于当前 Target。核对模块宏和条件编译，修正后用同一 Target 重建。 |
| `*** TOOLS.INI: TOOLCHAIN NOT INSTALLED` | Keil 工具链未安装或 license 异常 |
| `*** error 65: access violation` | Flash 算法不匹配目标芯片 |
| `No Algorithm found for` | 工程配置中未选择 Flash 算法 |

### ARMCC5 `#870-D` 与字符串转义异常

1. 原生日志出现 `#870-D: invalid multibyte character sequence`，或串口日志多出字面的 `\r` 时，核对实际编译器版本、当前 Target 参数和源文件字节。以 UTF-8 保存的源码在 ARMCC5 的多字节字符解释下可能误读紧跟中文的反斜杠或引号。用实际触发诊断的格式串与目标编译参数做最小复现。
2. 在 ARMCC 5.06 update 7 中，用 `--c99 --gnu --cpu Cortex-M0+` 编译包含 `"[%u] 第 %u 次打印中文\r\n"` 的 UTF-8 源文件，曾得到 `#870-D`，目标文件里的行尾为 `5C 72 0A`。检查目标文件或 AXF 中对应的整条字面量，包括格式占位符、换行和结束字节。搜索到中文子串只能确认那段字节存在。只改变换行转义或在原始多字节字符串后拆分字面量，仍需编译与字节证据验证。
3. 当协议要求 UTF-8 且问题局限于本次字符串时，可把非 ASCII 字符写成显式 UTF-8 字节。保留原文内容、格式占位符和约定的换行。若十六进制转义后紧接 ASCII 十六进制字符，用相邻的 ASCII 字面量隔开，例如 `\x87` 后跟 `A` 时写成 `"\x87" "ABC"`。改用其他源码编码或修改整个 Target 的字符集设置前，先确认项目约定及影响。
4. 用同一 Target 重建，确认诊断消失且 AXF 中该字符串的字节符合预期。要求 CRLF 时检查 `0D 0A`。本轮包含板测时再按已约定的范围烧录，从 `serial` 的原始 Hex 抓包复验，按约定的编码重组整条数据。
