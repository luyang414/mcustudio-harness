# 时钟树数据标准与只读整图计划

- 状态：T0–T5 实现已收尾，T6 暂不执行。桌面实时刷新指标保留在定向验收脚本中。
- 日期：2026-11-30
- 范围：`clock.json` 的 `mcu-clock-tree/1` 标准、`mcustudio.json.clock` v1、只读整图、统一时钟求值、手动/自动刷新
- 不在本次：时钟编辑、写回 RCC 代码、X6 画布、节点拖动、旧会话/旧包/旧工程兼容（未上线，不再处理）

## 0. 结论

本期交付 `mcu-clock-tree/1`、`mcustudio.json.clock`、共享求值和只读整图。第 1 节记录实施前样板的缺口，当前结构见第 2 节。

## 1. 当前 `clock.json` 的缺口

| 缺口 | 现状 | 影响 |
|---|---|---|
| 显示信息 | 50 个节点都没有 `label` | 无法显示 `SW`、`AHB PRESC`、`USART1` |
| 选项顺序 | 16 个 selector 的 `values` 全部与 V3 原版顺序不同 | mux 档位顺序错 |
| 选项 value | `options.values` 是排序后的数值（如 `1,128,...`），不是 `div1/div2` | 无法对应 `clock.values` |
| 节点粒度 | `PLL`/`MCO`/`TIM_PCLK` 等被合并 | 画不出独立 mux/分频器 |
| 连接 | 只有 `parent`/`consumerPaths`，部分 mux option 缺 `sources` | 整图拓扑不可靠 |
| `links` | `USB_CLK.upstream=PLL_CLK_MUL` 等引用不存在的 id | 与 `nodes` 不一致 |
| 版本 | `format: mcu-clock-tree-sample/1` | 不是正式标准 |

## 2. `mcu-clock-tree/1` 标准

### 2.1 类型与命名

节点 id 使用固定后缀，`kind` 与后缀必须一致：

| 类型 | 后缀 | 示例 |
|---|---|---|
| 时钟源 | `_SRC` | `HSI_SRC`、`HSE_SRC`、`LSI_SRC`、`LSE_SRC`、`MSI_SRC`、`HSI10M_SRC`、`HSI48M_SRC` |
| 选择器 | `_SEL` | `PLL_SRC_SEL`、`SYSCLK_SEL`、`MCO_SEL`、`RTC_SEL`、`LSC_SEL`、`COMP1_SEL` |
| 倍频器 | `_MUL` | `PLL_MUL`、`PLL1_MUL` |
| 分频器 | `_DIV` | `AHB_DIV`、`APB1_DIV`、`APB2_DIV`、`TIM_DIV`、`ADC_DIV`、`MCO_DIV` |
| 时钟输出/总线 | `_CLK` | `PLL_CLK`、`SYSCLK_CLK`、`HCLK_CLK`、`PCLK1_CLK`、`USART1_CLK`、`TIM1_CLK`、`ADC_CLK` |

`MSI_SRC` 是标准写法，不使用 `MID_SRC`。`_CLK` 用于最终时钟信号/输出，`label` 可显示 `HCLK`、`PCLK` 等简称。

### 2.2 顶层字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `format` | 是 | 固定 `mcu-clock-tree/1` |
| `series` | 是 | 系列名，如 `PY32F072E` |
| `vendor` | 否 | 厂商名，如 `Puya` |
| `source` | 否 | 手册/寄存器来源 |
| `nodes` | 是 | 节点数组；顺序决定同列节点顺序 |
| `consumerPaths` | 否 | 结构控制路径，查询缓存，不参与渲染 |
| `gaps` | 否 | 手册/SDK 缺口 |

### 2.3 节点字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 唯一节点 id，后缀匹配 `kind` |
| `kind` | 是 | `source` / `mux` / `divider` / `multiplier` / `output` |
| `label` | 是 | 图上显示名 |
| `inid` | 否 | 单输入节点的上游节点 id；mux 每档使用 `options[].source` |
| `control` | 否 | `mode: doubleUnlessDiv1` 的控制分频节点 id，如 `APB1_DIV`；必须是 `divider` |
| `field` | 否 | 选择寄存器字段，如 `RCC_CFGR.SW` |
| `fixedFactor` | 否 | 固定分频/倍频，如 `HSE_128_DIV` 为 `128` |
| `fixedHz` | 否 | 固定源频率，如 `HSI10M_SRC` 为 `10000000` |
| `mode` | 否 | `doubleUnlessDiv1`；由 `control` 节点的当前 factor 决定 |
| `options` | 否 | 选项数组，按显示顺序 |
| `limits` | 否 | `{ minHz, maxHz, inputMinHz, inputMaxHz, requiredHz }` |
| `constraints` | 否 | `{ variants?: [{ id, requiredFields, source, status }] }`；`requiredHz` 只放在 `limits` |

### 2.4 选项字段

| 字段 | 必填 | 说明 |
|---|---|---|
| `value` | 是 | 稳定 key；写入 `mcustudio.json.clock.values` |
| `label` | 是 | 图上显示，如 `×3`、`/4`、`HSI` |
| `source` | mux 必填 | 该档位接哪个上游节点 id |
| `factor` | divider/multiplier 必填 | 分频/倍频系数 |
| `hz` | source 选填 | 源档位频率（Hz） |
| `bit` | 否 | 寄存器原始编码；source 档位也要能映射 HSI 档位 |
| `reserved` | 否 | 保留档位，不可选但仍画出 |

### 2.5 连接与 consumerPaths

- 单输入节点由 `inid` 形成边；mux 每档由 `options[].source` 形成边；不写 `edges`/`links`/`outid`/`aliases`/`column`/`row`。
- `consumerPaths` 是结构控制路径，必须包含控制节点。例如：
  ```json
  "USART1": ["SYSCLK_SEL", "SYSCLK_CLK", "AHB_DIV", "HCLK_CLK", "APB_DIV", "PCLK_CLK", "USART1_CLK"]
  ```
  不能写成只有 `SYSCLK_CLK → HCLK_CLK → PCLK_CLK → USART1_CLK`，那样会跳过 `AHB_DIV`/`APB_DIV`。
- `outid` 不存储；加载时由 `inid`/`options[].source` 生成 `outids` 反向索引。
- `consumerPaths` 的 mux 前端源由 resolver 按 `clock.values` 生成 `activePath`；没有选值时结构路径仍可用于查询门控/路径，`activePath` 为 unknown。

### 2.6 导出映射（V3 `ui.cjs` → `mcu-clock-tree/1`）

| V3 节点 | 新 kind | 说明 |
|---|---|---|
| `text`/`select` 且 id 在源清单（`HSI_CLK`、`HSE_CLK`、`LSI_CLK`、`LSE_CLK`、`HSI10M_CLK`、`MSI_CLK`、`HSI48M_CLK`） | `source` | 即使 `value` 是 `@get` 也按源处理；频率来自 `fixedHz`/`options` |
| `text` 且 `value` 为空/来自 `inclk` | `output` | 输出/消费者 |
| `select` label 以 `/` 开头 | `divider` | `value` 用原 option value，`factor` 用 `/n` |
| `select` label 以 `x` 开头 | `multiplier` | `factor` 用 n |
| `mux` | `mux` | `options[].source` 取原 option 的 `inid` |
| `TIM_CLK_DIV` | `divider` | 强制 `id=TIM_DIV`、`inid=PCLK_CLK`、`control=APB_DIV`（F403 为 `APB1_DIV`/`APB2_DIV`）、`mode=doubleUnlessDiv1`；不写入 `clock.values` |
| `TIM_CLK` | `output` | 强制 `id=TIM_PCLK_CLK`、`inid=TIM_DIV` |
| `label` / `rect` | 丢弃 | 不作为时钟节点 |

- 源节点不能只靠 `value` 判断：HSE/LSI/LSE 的值是 `@get:` 表达式；导出器维护显式源清单和每系列 `OVERRIDES` 表。
- `inid` 取原 `_data.inid`；mux option 的 `source` 取原 option 的 `inid`；`value` 取原 `_data.options[].value`，不要用排序后的 `matchingOptions`。
- `bit` 从原 option 字段编码补；没有编码时省略。
- F403 用 **APB1=`div1`、APB2=`div4`** 的不对称输入验证两个 TIM 分支，防止串用 `APB_DIV`。

### 2.7 校验

- `id` 唯一、后缀匹配 `kind`；`inid`/`options[].source`/`control` 必须指向存在的节点，`control` 必须是 `divider`。
- 除 `source` 外，每个节点必须有 `inid` 或 `options` 连到上游；mux 必须有 `options`；divider/multiplier 必须有 `options` 或 `fixedFactor`（`mode:doubleUnlessDiv1` 例外）。
- 每档 `factor > 0`；图中无环；`clock.values` 的 key/option 必须合法。
- `limits`/`requiredFields` 引用的字段必须存在于 `clock.json` 的字段数据；缺失时标记约束未知，不能当作通过。

### 2.8 标准归属与发布

- `mcu-clock-tree/1` 的 schema、校验器、fixture 归设计仓（`knowledge/mcu/<vendor>/<subject>` 所在仓）维护；Harness 只引用格式版本和读取逻辑。
- 新格式必须发新知识包版本，不能原地替换同版本：安装器对同 `skill_id@version` 不同指纹返回 `skill_fingerprint_mismatch`。发布顺序：设计仓生成新 ZIP/指纹 → 更新 `knowledge-reviews.json` 查询审阅 → 用户安装 → 新工程绑定。
- 本次范围排除旧会话、旧包、旧工程兼容；新包只按 `mcu-clock-tree/1` 生成和读取。

## 3. `mcustudio.json.clock` v1

```json
{
  "clock": {
    "format": "mcu-clock-config/1",
    "part": "PY32F072R1BT7-E",
    "packageName": "LQFP64",
    "values": {
      "HSI_SRC": 24000000,
      "HSE_SRC": 24000000,
      "PLL_SRC_SEL": "HSI",
      "PLL_MUL": "PLLMUL3",
      "SYSCLK_SEL": "HSISYS",
      "AHB_DIV": "div4",
      "APB_DIV": "div1"
    }
  }
}
```

- `values` 的 key 是 `clock.json` 节点 id；value 是 option value（固定源用 Hz 数字）。
- 只存输入值，不存 `outclk`/派生频率。
- `part`/`packageName` 必须与工程一致；非法 key/value 记入 `clock.gaps`，不使整页失败。
- 旧字段 `pclkHz`/`ppre`/`adcDiv` 等不进入新契约；新工程只写 `values`。

## 4. 统一求值与查询

### 4.1 `clock-resolve` 结果

新增纯函数 `clock-resolve`，输入节点图 + `clock.values`，输出：

```ts
{ hz: number | null, known: boolean, valid: boolean | null, issues: string[], sourceConflict?: string }
```

- `known`: 频率可算；`valid`: HSE/PLL/SYSCLK/USB 等约束满足。`known=false` 表示缺输入；`valid=false` 表示有值但配置非法；`valid=null` 表示约束数据不足。
- 节点缺少上游：`hz=null, known=false`；不填默认值。
- 记忆化 + 环检测。

### 4.2 约束表达

- `limits`: `minHz`/`maxHz` 检查节点输出；`inputMinHz`/`inputMaxHz` 检查 PLL 输入范围；`requiredHz` 检查目标频率。
- `constraints.variants`: 允许同一目标有多个来源方案。每项 `{ id, requiredFields, source, status: "confirmed" | "source-conflict" }`；`requiredHz` 只在 `limits` 检查一次，variants 只负责字段组合。
- 节点字段表必须包含 `constraints`（至少 `variants`）；`requiredFields` 只是 `constraints.variants[]` 的简写，不再单独作为唯一规则。
- `source` 档位的 `bit` 必须能关联到 `RCC_ICSCR.HSI_FS` 等字段；缺字段时 `valid=null` 并输出 `constraint_unknown`。
- **USB 是手册/SDK 的来源冲突，不是单纯文字笔误**：手册 V0.2 §8.1.5 为 HSI 16 MHz ×3 = 48 MHz；SDK V1.1.2 USB 虚拟串口示例为 HSI 24 MHz ×2 = 48 MHz。T0 把两种组合都记为 `constraints.variants`：
  - `usb-rm`：`requiredFields` 对应 HSI_FS=2（16 MHz）、PLLMUL=1（×3），`status:"confirmed"`。
  - `usb-sdk`：`requiredFields` 对应 HSI_FS=4（24 MHz）、PLLMUL=0（×2），`status:"source-conflict"`；在适用条件核清前不判为非法，只显示来源冲突。
- 计算测试向量：F072E HSI 24 MHz、`SYSCLK_SEL=HSISYS`、`AHB_DIV=div4` → HCLK 6 MHz；`APB_DIV=div1` → PCLK 6 MHz；`TIM_PCLK_CLK` 6 MHz；ADC 用完整 fixture 断言 3 MHz。USB 两个变体都要跑：`usb-rm` 为 `known=true, valid=true`；`usb-sdk` 为 `known=true, valid=null, sourceConflict="usb-sdk"`，不得作为明确非法负例。整图和查询都必须呈现该来源冲突（图上警告徽标、回执 `sourceConflict`）。

### 4.3 单源求值器与构建

- 设计仓维护 `tools/clock-resolve.cjs`（无外部依赖）作为唯一源码；`bundle-skill.cjs` 把它内联/打包进单文件 `query.cjs`，不能 `require` 相邻模块，因为 Host 查询运行器只允许 `fs`/`path`。
- Harness 侧提交生成文件 `apps/agent-host/src/knowledge/clock-resolve.generated.ts`，文件头记录 `upstreamRepo`、`upstreamCommit`、`sourceSha256`；`scripts/sync-clock-resolve.mjs` 负责按固定 commit 重新生成并校验。
- CI 必须能在只有 Harness 的干净 checkout 下完成 `pnpm typecheck`/`build`：生成文件随仓提交，不依赖相邻设计仓；`sync-clock-resolve` 只做一致性校验，不作为构建前置网络/跨仓步骤。
- 禁止在 `query.cjs` 和桌面各手写一套公式；查询验收必须跑 **bundle 后的 `query.cjs`**，不能只测 `tools/query/query.cjs` 源文件。

### 4.4 查询口径

`rcc`、`resolve`、`verify` 共用同一求值器：

- 实例到消费节点：`USART1`→`USART1_CLK`，`ADC1`→`ADC_CLK`，`TIM2`→`TIM2_CLK`；无精确实例时去掉数字后缀匹配。
- `rcc` 的 `clockPath` 返回 `consumerPaths` 结构控制路径；`activePath` 只在 `clock.values` 能确定完整源和分频时返回，否则 unknown。
- **唯一请求结构**（`rcc`/`resolve`/`verify` 相同）：顶层只用 `clock`，不出现 `clockValues` 或顶层 `pclkHz`/`ppre`/`adcDiv`：
  ```json
  {
    "clock": {
      "values": { "SYSCLK_SEL": "HSISYS", "AHB_DIV": "div4" },
      "measured": { "pclkHz": 8000000, "ppre": 1, "adcDiv": 4 }
    }
  }
  ```
  `values` 是工程配置推导；`measured` 是本次查询的实测覆盖，二者都可省略。
- `rcc` 返回 `frequencySource: "request" | "clock.values" | "unknown"`，不覆盖原有 `source: "PCLK"`；实测与推导不一致时加 `frequencyMismatch`（含 `derivedHz`/`requestHz`）。
- `verify` 的 `resources.rcc` 必须按实例名索引（如 `resources.rcc.TIM2`、`resources.rcc.ADC1`），每项包含与 `rcc` 相同的 `frequencySource`/`frequencyMismatch`/`clockPath`；`checks[]` 只做状态摘要，不藏冲突。一次双实例请求要分别核对路径、频率来源和冲突。
- 首版整图只显示工程 `clock.values` 的推导值；查询回执负责显示实测值冲突。若要求图上提示实测冲突，必须先定义实测值来源、有效期和覆盖范围，不在本版实现。
- 没有 `clock.values` 且只有实测 `pclkHz` 时，**仅查询回执**的 `PCLK_CLK` 显示实测值，`SYSCLK_SEL`/`HCLK_CLK` 保持 unknown；整图不显示实测值，不从 PCLK 反推源/分频。

## 5. 视图与刷新

### 5.1 知识包文档

`data/ips/_shared/RCC.md`（用户称 clock.md）必须同步改：

- 节点名改为 `SYSCLK_SEL`、`PLL_SRC_SEL`、`PLL_MUL`、`AHB_DIV`、`APB_DIV`、`ADC_DIV`、`TIM_PCLK_CLK`。
- `clock.json` 改为描述 `mcu-clock-tree/1` 的 `nodes/options/inid/control/options[].source`。
- 增加 `mcustudio.json.clock.values` 和 `clock-resolve` 用法；删除与求值器重复的逐外设公式。
- 验收：`RCC.md` 搜不到旧 id；`USART1/TIM1/ADC1` 示例与 `clock-resolve` 结果一致。

### 5.2 整图

- 只读整图。系统主干保留连线，外设和输出时钟用局部分支展示，远端输入以来源 ID 表达。节点与来源由 `nodes`、`inid` 和 `options[].source` 推导。
- source 浅绿、mux 蓝色梯形、divider/multiplier 橙色、output 绿色/中性；mux 每档一行显示 `label + bit`，选中行高亮。
- 默认适配宽度，超出纵向滚动；无编辑、无实例下拉、无拖动。
- 有频率时显示数值，缺输入时显示未知。节点校验失败或存在来源冲突时显示对应的警告。

### 5.3 刷新

- 手动“重新读取”。首次捕获时钟配置前监听 `mcustudio.json` 所在目录，支持原子替换和 300 ms 防抖。窗口 focus/visibilitychange 兜底，切换监听目标时关闭旧监听，刷新后回到当前硬件页签。
- 每次读取捕获 `projectRoot + sessionId + skillId@version + contentFingerprint + clock 配置修订号`；响应回来重核，任一变化丢弃迟到结果。
- 保留旧图只限同工程、同会话、同知识绑定、同配置修订；切换或配置变更后显示过期/重新读取。
- `clock.json` 更新走重新安装/手动刷新，不监听安装目录。

## 6. 实施步骤

| 里程碑 | 内容 | 退出标准 |
|---|---|---|
| T0 契约与 fixture | 定稿字段表、完整 F072E fixture（`clock.json` + `clock.values`）、约束/ USB 变体、最小同源求值器与 F072E 断言 | fixture 断言 HCLK 6 / PCLK 6 / TIM_PCLK 6 / ADC 3 MHz；USB 两个变体行为明确；无设计仓的干净 checkout 可跑 |
| T1 导出与打包 | 设计仓导出节点/options/labels/control；`bundle-skill.cjs` 内联求值器生成单文件 `query.cjs`；更新 `RCC.md`、`query.cjs` 测试 | F072E 节点/顺序一致；F403 APB1=/1、APB2=/4 两个 TIM 分支通过；打包查询通过 |
| T2 求值扩展 | 边界用例、跨系列/跨厂商求值测试 | `known/valid/issues`、缺输入、越界、sourceConflict 测试通过 |
| T3 读取与 DTO | `view-reader.ts`、`project-config.ts` 读新格式和 `clock.values`；查询契约接 `clock` 输入 | 同一 fixture 的图与查询结果一致 |
| T4 渲染 | `ClockView.tsx` 展示系统主干和局部分支 | 一张图显示全部节点，远端连线用来源标识 |
| T5 刷新 | 目录 watcher + 配置修订号 + renderer 事件 + 手动按钮 | 连续保存、原子替换、切会话不串数据 |
| T6 复制 | 批量导出其他系列/厂商 | 至少两个系列同标准；含一个非 Puya 样本 |

## 7. 验收

- `clock.json` 只用 `mcu-clock-tree/1`；节点有 `id/kind/label`，option 有 `value/label`，mux 有 `source`，divider/multiplier 有 `factor`，`TIM_DIV` 有 `control`。
- T0 fixture 可执行：HCLK/PCLK/TIM_PCLK/USART1 均 6 MHz，ADC 3 MHz；`AHB_DIV /4` 的 `bit=9`。
- F072E 拓扑来源为 48 个 X6 节点（含 5 个纯标签）、33 条画布边。核对逻辑分支的源、档位、输出，尤其 `APB_DIV → MCO_SEL → MCO_DIV`。渲染验收按主干连线、局部支路和来源 ID 核对。
- F403 不对称 APB：`APB1=/1`、`APB2=/4` 的两个 TIM 分支分别得到正确 TIM_PCLK，不能串用 `APB_DIV`。
- USB 双变体：`usb-rm` 为 `valid=true`；`usb-sdk` 为 `known=true, valid=null, sourceConflict="usb-sdk"`，整图警告和查询回执都能呈现，不能记为普通 48 MHz 通过。
- 查询/图一致：`rcc`、`resolve`、`verify` 与整图共用同一 fixture、同一求值器；`verify` 双实例 `resources.rcc.TIM2`/`resources.rcc.ADC1` 各自带路径、`frequencySource` 和冲突信息；`clock.values` 与实测值冲突时回执有 `frequencySource`/`frequencyMismatch`。
- 刷新：改 `clock.values` 后 2 s 内更新；连续保存、原子替换、切会话不出现旧图覆盖新配置。
- 页面无编辑控件、无 mux 下拉、无节点拖动。

## 8. 风险

- `query.cjs` 的 `clockPath` 会从 `SYSCLK/HCLK/PCLK` 变成新节点 id；设计仓查询回执、`sample.test.cjs`、RCC 指南和快照必须一起更新。
- `clock.json` 的 USB `PLLMUL` 与 `RCC.md` 冲突；T0 先核对手册/SDK，再冻结。
- 复杂 PLL/多 APB 用多个 `_DIV`/`_MUL`/`_SEL` 组合；遇到新语义先评审再升格式小版本。
- `mcustudio.json.clock` 写入端不在本计划范围；写入端必须复用同一套校验。
