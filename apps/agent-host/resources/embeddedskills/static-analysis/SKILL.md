---
name: static-analysis
description: Run cppcheck, clang-tidy, or GCC -fanalyzer on embedded C/C++ using the selected firmware's build context. Use to summarize diagnostics and to screen MISRA C rules within an explicit scope. Do not use to build firmware; use a build Skill.
metadata:
  keywords: "cppcheck,clang-tidy,fanalyzer,MISRA C,静态分析,嵌入式 C,诊断"
---

# 固件静态分析

收集选定的构建目标、源文件、编译器及其版本、现有的编译数据库或编译参数、生成头文件、宏定义、包含路径、语言和目标平台选项。用 `cppcheck --version`、`clang-tidy --version` 或工程 GCC 的 `--version` 确认工具可用。用该 GCC 的 `--help=common` 核对是否支持 `-fanalyzer`。记录缺失前置条件造成的覆盖缺口。保留原有构建上下文，报告和临时目标文件写入约定的输出目录。

| 分析需求 | 执行方式 |
|---|---|
| 扫描工程或指定源文件并汇总发现 | 向 cppcheck 提供工程或文件，生成 XML 报告 |
| 对选定的翻译单元做语义检查 | 使用 clang-tidy，提供兼容其 Clang 前端的编译数据库 |
| 用工程实际使用的 GCC 交叉编译器检查执行路径 | 核对原编译命令，加上 `-fanalyzer` 后执行 |
| 筛查 MISRA C 规则 | 核对规则版本和覆盖范围，使用 cppcheck 的 MISRA 附加组件 |

以当前工程为工作目录。编译数据库为该命令指定其他目录时，使用条目中的目录。 [分析器命令、输出与错误处理](references/analyzers.md)

汇报工具及版本、目标配置、受检文件和规则，并说明发现的位置、规则号及诊断路径。列出分析失败的翻译单元、缺少的生成头文件及其他跳过项。无发现的结论适用于已完成检查的文件和规则。MISRA 合规还需要相应的审查证据。
