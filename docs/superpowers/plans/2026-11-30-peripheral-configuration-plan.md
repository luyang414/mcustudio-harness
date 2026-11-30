# 外设配置标准实施计划

- 状态：评审稿（待审核）
- 日期：2026-11-30
- 范围：`mcu-peripheral-config/1` 标准草案、ADC/TIM 首版验证、`peripheral_config`/`peripheral_fields` 查询动作、旧 `parameters.json` 兼容
- 暂缓：USB CDC+MSC 组合、`mcu-device-index/1`、通用 schema 冻结
- 不在本次：完整配置器模型、`appliesWhen`/`disabledWhen` 表达式引擎、`plan` 求解、MCP server、配置 UI、代码生成、写回工程

## 0 结论与已确认决策

1. 不再使用“外设卡”这个名字，统一叫**外设配置**（peripheral configuration）。
2. 外设配置是**预编译知识包**：构建时从 SDK、`template-contract`、参考手册提炼结论，运行时 Agent 优先直接使用，不再每次查手册。
3. 参数名、字段路径、合法值和默认值**沿用 SDK 原名/token**，例如 `Resolution`、`ADC_RESOLUTION_12B`；不另造语义名。
4. 保留 V3 `MODE`/`Parameter` 的语义分工，但不复用 UI JSON 层级：
   - `modes`：工作方式，决定功能路径和可用信号/引脚；
   - `parameters`：工作方式确定后的配置值；
   - 时钟、引脚、NVIC、DMA 继续由 `clock.json`、`pins.json`、`nvic.json`、`dma.json` 负责，不复制进配置。
5. 首版不引入 MCP server，在现有 `knowledge_query` 上扩展一组内部 action。
6. 审核结论：先进入 ADC/TIM 小范围验证，暂缓冻结通用 schema；`sdkType` 从配置摘要和首版 schema 删除。

## 1 标准定义

### 1.1 文档

| 文件 | `format` | 职责 |
|---|---|---|
| 外设配置 | `mcu-peripheral-config/1` | 一个 IP/系列：实例、工作方式、参数结论、约束结论、模板/SDK/手册入口、覆盖 |
| 器件索引 | `mcu-device-index/1`（暂缓） | 一个料号/封装：实例列表、配置引用、资源文件引用；首版直接复用现有 `ips.json`，出现现有索引无法表达的需求再定 |

外设配置由设计仓维护；harness 只消费查询结果，不复制数据。

### 1.2 外设配置字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `format` | 是 | `mcu-peripheral-config/1` |
| `id` | 是 | `<vendor>.<series>.<kind>` |
| `kind` | 是 | `adc`/`tim`/`usb`/`usart`/`spi`/`i2c`/`gpio` 等 |
| `title` / `summary` | 是 / 否 | 名称与一句话摘要 |
| `vendor` / `series` | 是 | 厂商、系列 |
| `status` | 否 | `draft`/`stable`/`deprecated` |
| `instances` | 是 | 实例/能力分组：`names`、`variant`、`note` |
| `modes` | 是 | 工作方式：`name`、`appliesTo`、`signals`、`note`；每条只写该实例实际可用的逻辑信号 |
| `parameters` | 是 | SDK 对齐的参数结论：`name`、`sdkPath`、`type`、`values`、`default`、`appliesTo`、`modes` |
| `constraints` | 是 | 短陈述句结论：`id`、`statement`、`severity`、`source`、`verified` |
| `templateContract` | 是 | 完整参数/合法值/验证宏的真源 |
| `sources` | 是 | 手册章节、SDK 头文件/源文件、例程、chunk |
| `coverage` | 是 | `verified`/`documented`/`unverified`/`not-covered` |
| `build` | 是 | 来源版本、生成器、生成时间 |

明确不放进配置：

- `instances.clock`：时钟由 `clock.json`/`RCC.md` 和现有 `rcc` 查询负责；
- `sdkType`：精确 C 类型随 SDK 版本漂移，需要时查 SDK 头文件；
- 每个参数的全部 options：完整值由 `templateContract`/SDK 头文件提供；
- UI 的 `label`/`tips`/`visible`/`appliesWhen`；
- 寄存器地址、位域、复位值；
- 代码模板和 HAL/LL 结构体赋值。

### 1.3 工作方式与参数的分工

| V3 结构 | 外设配置对应 | 说明 |
|---|---|---|
| `MODE` | `modes` | 例如 `asynchronous`、`pwm`、`inputCapture`；决定信号/引脚集合 |
| `Parameter` | `parameters` | 例如 `Prescaler`、`Period`、`Resolution`；工作方式确定后的值 |
| `GPIO` | `pins.json` | 引脚/AF 候选 |
| `NVIC` / `DMA` | `nvic.json` / `dma.json` | IRQ/DMA 事实 |
| `RCC` / 时钟 | `clock.json` / `RCC.md` | 时钟源、分频、门控 |

## 2 数据来源与构建

| 数据 | 来源 |
|---|---|
| 参数、合法值、验证宏、头文件行 | `template-contract/<IP>.json` |
| 实例、时钟门控、IRQ、DMA | `ips.json`、`nvic.json`、`dma.json` |
| 引脚/AF | `pins.json` |
| 行为、时序、条件 | 参考手册 `chunks.jsonl` |
| 官方用法 | SDK `Projects/.../Example/<IP>/` |

构建流程：

1. `build-config` 从 `template-contract` 生成参数结论草稿（SDK 字段名/类型/值/默认值）。
2. 人工补充 `modes`、约束结论、覆盖和 `pitfalls`，逐条绑定 `source`。
3. `check-config` 校验字段、SDK 名称、source 引用、单文件大小和 `build.sourceVersions`。
4. 来源版本变化时重新生成并标记 stale；冲突时以 `template-contract` 为准。

## 3 查询契约

在现有 `knowledge_query` 上增加四个 action。所有请求沿用 Host 的四个绑定字段：

```json
{
  "packageId": "puya.py32f072e",
  "packageVersion": "0.1.16",
  "device": "PY32F072R1BT7-E",
  "package": "LQFP64",
  "action": "peripheral_config",
  "instance": "TIM14"
}
```

| action | 输入 | 输出 | 用途 |
|---|---|---|---|
| `peripheral_list` | `device`、`package`，可选 `kind` | 实例/kind/摘要 | 确认有哪些外设 |
| `peripheral_config` | `device`、`package`、`instance` | 当前料号/封装/实例的工作方式、关键参数、约束和覆盖缺口，约 4–10 KB | **默认入口**，Agent 直接使用结论 |
| `peripheral_fields` | `device`、`package`、`instance`，`field`（SDK 字段名或路径） | 该字段的完整合法值或范围、可打开来源 | 配置不够时按字段下钻，首版不做批量浏览/游标 |
| `peripheral_sources` | `device`、`package`、`instance`，可选 `kind` | 手册 chunk、SDK 头文件、官方例程路径 | 审计结论、处理 unknown/冲突 |

返回原则：

- `peripheral_config` 默认返回结论，Agent 不先读原始手册；
- `peripheral_fields` 首版只按 SDK 字段名或路径查一个字段，返回完整合法值/范围及来源；
- 字段来源缺失时明确返回覆盖缺口，不出编造值；
- 状态：`ok`/`missing_input`/`not_covered`/`invalid_input`/`binding_mismatch`；
- 每个约束结论带 `source`/`verified`，`not-covered` 明确标注缺口。

## 4 实施步骤

| 阶段 | 内容 | 退出标准 |
|---|---|---|
| T0 缩小草案 | 设计仓只保留 `mcu-peripheral-config/1` 的 ADC/TIM 配置；删除 `sdkType`、`instances.clock`、`features`；`mcu-device-index/1` 暂不定 | `check-config.py` 通过；ADC/TIM 配置与 `template-contract` 字段名/token 一致；不宣称冻结通用 schema |
| T1 查询动作 | 在 `tools/query/query.cjs` 先实现 `peripheral_config`，再实现 `peripheral_fields` 按字段下钻 | 旧动作零回归；`peripheral_config` ≤10 KB；`peripheral_fields` 单字段返回完整合法值/范围及来源 |
| T2 对照实验 | 用现有包分别跑 **ADC1 单通道** 和 **TIM14 单通道 PWM**：一组走现有 `guide`/`parameters`/资源查询，一组从 `peripheral_config` 开始 | 比较通道/封装候选/SDK token/时钟换算正确性，再比较查资料次数与上下文用量；若主要收益来自指南内容，优先增强现有 `guide` |
| T3 条件扩展 | 仅当 T2 证明配置值得维护，再补 USB 中间件边界样例和第二厂商 | USB 只作为边界样例，不列首版通过条件；第二厂商通过同一查询器 |

## 5 验收

- `check-config.py` 通过，ADC/TIM 配置合法；单文件 ≤10 KB。
- 参数名、`sdkPath`、`values` 与 `template-contract`/SDK 头文件一致；`templateContract` 可打开。
- `modes` 按实例给出实际可用逻辑信号：TIM14 的 `pwm` 只有 `CH1`，不能复制 TIM1 的 CH1–CH4/CH1N–CH3N。
- `parameters` 用 `modes` 标注适用范围（如 `Pulse` → `pwm`），不重复时钟、引脚、NVIC、DMA。
- `peripheral_config` 默认响应 ≤10 KB；`peripheral_fields` 单字段结果可解释来源。
- 旧 `knowledge_query` 动作全部回归。
- 不把 USB CDC+MSC 组合列为第一版通过条件。

## 6 风险

| 风险 | 处理 |
|---|---|
| 配置结论过时 | `build.sourceVersions` + 内容哈希；来源升级后重建/标记 stale |
| 结论与 SDK 冲突 | 构建时对照 `template-contract`；冲突标记 `source-conflict`，以来源为准 |
| 配置仍然太重 | 参数只留决策相关；完整值回查 `peripheral_fields` |
| AI 漏掉手册细节 | `coverage` 标 `unverified`/`not-covered`；`peripheral_sources` 提供回查入口 |
| 第二厂商格式差异 | 统一外壳，厂商扩展用 `x-*` |

## 7 仓库边界

- **设计仓 `chip-knowledge-design`**：标准、schema、配置数据、`check-config.py`、`tools/query/query.cjs`。
- **harness**：消费 `knowledge_query` 回执、调整会话提示词/工具说明与验收；不复制配置数据。
- 本计划存放在 harness `docs/superpowers/plans`，供审核；设计仓保留对应设计文档与 schema。
- 参考（设计仓，仓外路径）：`D:/WorkSpace/AI/chip-knowledge-design/docs/mcu-studio/knowledge/外设配置设计.md`、`D:/WorkSpace/AI/chip-knowledge-design/plan/2026-11-30-外设配置标准实施计划.md`
