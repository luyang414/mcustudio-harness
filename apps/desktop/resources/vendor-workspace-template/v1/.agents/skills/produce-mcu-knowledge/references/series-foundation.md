# 系列基础包

在厂商仓根执行命令。下例用 `<series>` 表示 `mcu/<vendor>/<series-id>`，系列目录是 `knowledge/<series>/`。原件放在 `inputs/raw/` 或经用户指定的目录，通过 `--sources-root` 传给工具。产物写到 `build/` 下一个新运行目录。

| 步骤 | 输入与产物 | 检查 |
| --- | --- | --- |
| 1. 来源和覆盖基准 | 在 `sources.json` 登记实际读取的 PDF、DOCX、SDK 等输入的版本、路径、摘要和分发范围。按原件整理 `coverage-baseline.json` 的 `parts[]` 与 `items[]`。 | 维护者对照原件确认基准。每项含稳定键、适用料号、来源 ID 和定位。用独立基准核对解析计划与结果。 |
| 2. 产品整表 | 从产品表和订购信息提取完整料号、规格、封装映射，从表生成 `module.parts`。 | 保留单位、合并值、脚注和型号差异，逐项核对适用料号。 |
| 3. 引脚和复用整表 | 按交付范围提取各封装的脚位标识、原厂名称、复位用途及原件提供的复用、附加功能。 | 按脚位映射核对总数，保留电源、地和保留脚。同封装名的不同脚位布局分开登记。用原厂资料区分固定功能、数值 AF 和其他选择条件。 |
| 4. 时钟和共享资源 | 按[系列时钟 Skill](../../produce-mcu-clock/SKILL.md)一次制作完整时钟树、实例 RCC 和公共指南。同一步核对共享实例、NVIC 和 DMA。 | 核对节点、连线、频率规则和寄存器值。每项关联原厂页/表或源码文件及行号。 |
| 5. SDK 与 profile | 固定 SDK 版本和文件树摘要，在系列 profile 登记器件名、内存、启动、链接和工具链输入。 | 把器件名、容量和起始地址与原厂工程、设备头和设备包对账。 |
| 6. 候选、复核和发布 | 构建候选，校验最终内容，生成仓内 Viewer 批次。经维护者确认同一批次后打包。 | 产品、脚位、AF、时钟和共享资源均可查询或浏览。基础包的 `capabilities` 和 `coverage.json` 的 `items` 为空，专项查询报告 `not_covered`。归档有自己的 Skill、引用、查询入口和内容指纹。 |

数据手册优先用 WPS 单 Sheet 提取整表，核对合并单元格和跨页续表。无 WPS 时可采用原厂 DOCX、PDF 表格工具或模型辅助识别。记录实际工具和输入版本，分歧回查原件。缺证项进入问题清单。覆盖基准需要逐料号、逐封装和逐时钟连接的预期项，表号目录用于导航。

## 发布数据与整表证据

从已验证归档读取 `devices/<料号>/` 下 `info.json`、`pins.json`、`ips.json`、`nvic.json`、`dma.json` 的结构，作为发布转换的默认格式。按本系列原件保留引脚的 SDK 符号、以 IRQ 名索引的向量和关联实例、DMA 请求与通道引用、实例及其 RCC。格式变化用实际归档复验硬件视图与 `info`、`pin`、`instances`、`rcc`、`nvic`、`dma` 查询。

Viewer 的芯片信息与引脚使用整表来源。在 `evidence-map.json` 登记 `table:products` 和所交付的 `table:pins`。公布数值 AF 时登记 `table:af`。原厂将 AF 和脚位合在同一张表时，这两个键可指向同一出处。用登记来源、表号和页码或页范围定位，遇到冲突、勘误和派生规则时记录具体位置。

## 厂商适配

- 先确认资料和交付范围。原厂有封装脚位时，保留原厂编号或球位（如 `A1`）。有数值 AF 时，在 `functions[].af` 填非负整数。固定功能保留信号名，省略 `af`。使用重映射、信号矩阵或其他选择方式时，按原厂定义保留选择器、SDK 值与适用条件。只有确有数值 AF 的记录使用 `af`。
- 资料缺失或本次未交付时，在 `coverage.json` 的 `gaps` 记录范围和原因。未提供封装表可省略 `pins.json` 和 `package-pinouts.json`，归档查询应报告 `not_covered`。尚未取得 AF 资料时仍可发布经核对的脚位表。从独立基准已确认的项目若缺失，先补齐或请维护者重新确认交付范围。
- 按本系列 `module.json` 登记的解析和构建入口修改提取、映射和发布转换。在 `tests/verify-bundle.mjs` 的 `checkBundle` 加入本系列的档位、选择器或特殊封装校验。默认 `tools/build/lib/device-inventory.mjs` 检查料号、封装、脚位重复、已提供的数字 AF 和表间一致性。厂商规则确实超出默认表达时，可修改这份仓内脚本并加通过及拒绝用例。用 `knowledge:verify`、Viewer 和归档查询确认改动后的兼容性。

## 准备系列运行

1. 确认本仓 `prepare.mjs` 实现 `--scope series`，`module.production.seriesParseEntry` 指向已存在的解析脚本，系列目录有基准与计划。覆盖条目的 `step` 使用 `products`、`pins`、`resources`、`profile`。计划绑定基准摘要。
2. 维护者根据原件复核后提交 `mcu-vendor-coverage-confirmation/1` JSON。记录 `target`、`coverageBaselineDigest`（基准文件 SHA-256）、`sourceDigests`（以来源 ID 为键，值为登记的 `sha256:<摘要>` 或 `sha256-tree:<摘要>`）、`reviewer`、`reviewedAt` 和 `verdict: "confirmed"`。维护者在独立环境签名。发布环境将 `MCU_VENDOR_REVIEW_PUBLIC_KEY` 指向预先配置的仓外可信 PEM 公钥。Agent 工作区接收确认记录和分离签名。准备命令复制原件和签名到运行目录，下游重新校验。合成样例和本地演练可在准备阶段带 `--preview`，正式归档需要签名。
3. 执行系列准备命令。输出 `parse-request.json`、`parse-run.json`、`parse-result.json`，`status: parsed` 表示准备和解析对账成功。

```text
node tools/vendor-knowledge/prepare.mjs --series <series> --scope series --coverage-confirmation <维护者确认文件> --coverage-signature <分离签名> --sources-root <原件目录> --run-dir <新运行目录>
```

## 生成和交接

确认系列构建入口能消费系列请求与解析结果，然后在同一运行目录执行构建与验证。构建器应按独立基准再次核对实际写入候选的数据。

```text
pnpm knowledge:build --series <series> --scope series --sources-root <原件目录> --run-dir <运行目录>
pnpm knowledge:verify --series <series> --scope series --skill-dir <候选目录>
node tools/vendor-knowledge/review.mjs --series <series> --run-dir <运行目录> --skill-dir <候选目录>
```

检查本仓系列复核入口支持整表、完整时钟模型和候选指纹。生成批次后运行 `pnpm review:serve` 并打开批次链接。

维护者核对 Viewer 导出的本次确认并签名，将记录和签名交给系列发布入口，保留归档 SHA-256。基准与候选确认都签原始 JSON 字节，可由维护者在独立环境执行 `openssl pkeyutl -sign -rawin -inkey <Ed25519私钥> -in <确认JSON> -out <签名文件>`。使用验过的发布工具和预先配置的公钥。`local_only` 演练候选可在打包时显式使用 `--preview`，回执标记 `reviewStatus: preview`。

    node tools/build/pack-release.mjs --series <series> --scope series --skill-dir <候选目录> --review-run <运行目录> --review-confirmation <确认文件> --review-signature <分离签名> --out <发布目录>

旧版按单料号和任务生成的 Viewer 批次与发布命令用于专项诊断，系列构建、复核或发布入口缺失时先补对应仓内工具并运行合成夹具。

续跑时先看 `parse-run.json` 和已有步骤回执。逐项重算实际输入、上游与输出摘要。仅复用状态成功且摘要匹配的步骤。步骤回执缺失时在新目录重跑。候选变化时重新生成批次并重新确认。
