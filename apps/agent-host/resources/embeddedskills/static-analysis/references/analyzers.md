# 原生静态分析器

优先使用该目标已有的编译数据库。使用前核对其中的命令、工作目录和响应文件。分析工具与编译器选项应来自可信的工程环境。若同一源文件在数据库中有多条记录，确认实际分析所用的构建配置。

## cppcheck

向 `--project` 传入实际的 `compile_commands.json`。没有数据库时，显式指定源文件路径、实际生效的 `-I` 与 `-D`、语言标准、目标数据模型和适用的库配置。用 `--file-filter` 将范围限制到用户请求的翻译单元。

```sh
cppcheck --project=build/compile_commands.json --enable=warning,style,performance,portability --xml --xml-version=2 --error-exitcode=2 2> cppcheck.xml
```

XML 输出到 stderr。执行接口不支持 Shell 重定向时可直接捕获 stderr，也可以在当前版本支持时使用 cppcheck 的 `--output-file=...`。保留进程退出码和控制台日志。退出码 2 是示例指定的诊断退出码。解读结果前，检查 XML 和日志中是否有缺失头文件、预处理失败或运行未完成。

使用 Python 3.10+，以脚本的绝对路径读取已保存的 XML v2 报告，按严重程度和检查 ID 统计发现。示例中的 `<skill-dir>` 取自 `read_skill(name="static-analysis")` 回执的 `Directory`。用工程目录作为工作目录，将脚本的绝对路径作为独立参数传给 Python。报告格式错误、混入其他输出或格式不支持时，脚本以非零值退出并在 stderr 给出错误。 [XML 汇总脚本](../scripts/cppcheck_summary.py)

```sh
python -B "<skill-dir>/scripts/cppcheck_summary.py" cppcheck.xml
```

筛查 MISRA C:2012 时，确认当前 cppcheck 附带可检查该版本的 MISRA 组件，再添加 `--addon=misra`。核对组件版本、Python 依赖和初始化日志。附加配置包含受许可约束的规则正文时，将规则正文留在用户的授权环境。汇报规则版本、实际覆盖的检查项、工具版本、翻译单元、抑制项，以及人工审查和工具的覆盖缺口。将必要的人工审查与批准的偏离项单独作为合规证据。

## clang-tidy

`-p` 指定包含 `compile_commands.json` 的目录。明确选择检查项，并用 `--list-checks` 核对可用项。示例参数仅选择诊断并导出报告，源码保留原样。

```sh
clang-tidy -p build --checks="-*,clang-analyzer-*,bugprone-*" --export-fixes=clang-tidy.yaml src/main.c
```

保留控制台诊断和可选的修复建议 YAML。按翻译单元分别调用时，每次使用独立的报告路径。记录不支持的编译选项、缺失的生成头文件，以及 sysroot 或目标配置错误。若 Clang 需要调整目标或工具链选项，记录实际生效的参数和已完成分析的翻译单元。使用目标工具链对应的头文件。

## GCC 静态分析

使用目标编译命令中的实际 GCC 交叉编译器，并在该条目指定的目录执行。保留预处理、语言、架构、ABI、优化和 sysroot 选项。每次重放一个 C 翻译单元的编译命令。检查展开后的响应文件，移除原 `-o` 及 `-MMD`、`-MF`、`-MT`、`-MQ` 等依赖输出选项。用 `-c -o` 将临时目标文件写入已存在的输出目录。检查工程自定义的转储和插件产物，确保它们也写入约定路径。GCC 静态分析在编译时运行，依赖编译器启用相应的分析过程。

```sh
arm-none-eabi-gcc -mcpu=cortex-m4 -mthumb -Iinclude -DAPP_CONFIG=1 -fanalyzer -c src/main.c -o analysis/main.o
```

将示例选项替换为该翻译单元实际使用的参数。保留 stderr 中的 `-Wanalyzer-*` 标记和事件路径。编译失败、不支持的 GCC 版本和分析器的复杂度限制都会影响覆盖范围。记录退出码及实际核对过的问题。编译成功时仍可能有警告，按诊断路径归并同一根因。
