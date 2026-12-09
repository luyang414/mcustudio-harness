# 时钟发布契约

用 [Skill 中的校验命令](../SKILL.md)检查候选。自包含的最小包示例位于 `examples/minimal-series`。发行包使用以下结构。

| 文件 | 必需内容 |
| --- | --- |
| references/knowledge/clock.json | `format` 为 `mcu-clock-tree/1`。`nodes` 每项有 `id`、`kind`、`label`。ID 由时钟名称和类型后缀组成，且在树内唯一。`source`、`mux`、`divider`、`multiplier`、`output` 依次使用 `_SRC`、`_SEL`、`_DIV`、`_MUL`、`_CLK`。 |
| references/knowledge/devices/<料号>/ips.json | instances 以原厂实例名为键。rcc.source 记录时钟，enableRegister 和 enableBit 记录有证据的门控。共用门控的多个实例分别引用同一寄存器位。 |
| references/knowledge/evidence-map.json | 关联时钟原图、寄存器和实例。按包现有证据格式记录 rcc:<实例>:gate、rcc:<实例>:divider 或 rcc:<实例>:multiplier 等键。 |
| references/knowledge/ips/_shared/RCC.md | 共用时钟配置、派生时钟、门控、限制、出处和覆盖范围。 |
| references/query-contract.md 与 query.cjs | 说明并实现查询入口、包绑定字段、工程选值和结果状态。 |

时钟源用 `fixedHz`、`options` 或显式工程频率。分频和倍频的 `inid` 引用直接上游，mux 用 `options[].source` 枚举候选上游。分频和倍频的 `fixedFactor` 或 `options[].factor` 填有限且大于 0 的 JSON 数字，允许小数。可配置档位的 `value` 是档位 ID，`bit` 保存原厂寄存器字段编码。限制用 `limits`，在 RCC 指南列有条件限制的适用范围。派生关系使用仓工具可求值的规则，补充新规则时先验证求值器。

`consumerPaths` 按实例保存从上游到下游的结构路径。每个节点都须存在，每对相邻节点都须对应下游的 `inid` 或 mux 的一个 `options[].source`。实例可共用 `PCLK_CLK` 等总线时钟作为终点。`control` 引用用于计算派生时钟，同时记录在 RCC 指南。实际选择及其路径由求值器计算。结构校验后按独立的原件基准对账，验证停用档、共享门控和变体适用性。

使用归档内 `query.cjs` 发送 JSON 请求。绑定字段为 `packageId`、`packageVersion`、`device`、`package`。`action` 为 `rcc`，`instance` 为原厂实例名。`includeFrequency: false` 查询结构路径与门控。`clock.values` 和工程配置的 `values` 都以节点 ID 为键。分频和倍频优先填实际除数和倍数，例如 `{"PLL_MUL": 2, "APB_DIV": 1}`。也支持厂商档位 ID，多个档位共用一个数值时须填档位 ID。mux 填档位 ID，可变源频率以 Hz 为单位。检查 `activePath` 和 `frequencyHz` 是否对应工程选值。验证缺必要选值时返回 `missing_input`，非法选档时返回 `invalid_value`，超出适用范围时返回 `not_covered`。
