# 外设参数的转换与校验

厂商解析脚本从资料中提取属性、原厂值和证据。由 `module.build.entry` 登记的构建脚本将这些事实转换成发布 JSON。参考导出模板中的 `examples/minimal-series/series/scripts/parse-table.mjs` 和 `build-candidate.mjs`，两者演示从 SDK 常量提取数值、生成参数文件、登记实例 profile 并链接证据的过程。真实系列按实际手册和 SDK 修改这两个入口。

- `ips/<IP>/parameters.json` 用 `profiles` 登记定义，可以内联 `parameters`，也可以用 `modules` 和分组组织，或用相对 `path` 引用同目录下的独立 profile 文件。展开同一 profile 后，字段名须唯一。
- `enum` 的 `options[].value` 沿用原厂值和类型，例如字符串档位 `"0"`。`integer` 的 `min`、`max` 和可选 `templateInitial` 使用 JSON 整数。`boolean` 初值使用 JSON 布尔值。例程实选值可写作 `referenceValue` 并保留来源。转换时以实际字段语义选择类型和单位。
- `appliesWhen` 与选项的 `disabledWhen` 按字段引用 `eq`、`in` 或 `notIn`。复杂的原件限制先在指南写清楚并补查询用例。脚本检查条件格式和引用，具体选值与条件效果由查询回归验证。
- `devices/<料号>/ips.json` 按原厂实例登记 `ipType` 和 `profile`。实例参数有差异时，`parameterOverrides` 按同名字段替换整条定义，`removedParameters` 移除不适用字段。测试变体实际生效的参数和选项，资源继续引用基础包。

在厂商仓根运行，下例路径替换成实际转换后的文件。

```sh
node tools/vendor-knowledge/validate-peripheral.mjs --catalog "path/to/parameters.json"
```

整包运行 `pnpm knowledge:verify --series <series> --skill-dir <候选目录>`。该入口对已声明外设复用格式校验，核对实例 profile 和实例覆盖后的参数，并执行包内查询。厂商需要支持其他字段类型、条件或参数布局时，可修改仓内转换、校验和查询脚本，补对应的通过与拒绝用例，再按[发布流程](release-workflow.md)复验归档。
