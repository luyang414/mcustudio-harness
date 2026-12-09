# 外设专项构建、复核及打包

## 构建前的基础包校验

将专项实际使用的基础包作为本仓构建输入。通用 `prepare.mjs` 校验任务、目标和资料的登记，`build.mjs` 核对请求与登记。基础包的 ID、版本、内容指纹、逐文件摘要和目标适用性由本系列的构建入口核对。仓内可以复用 `tools/build/lib/base-knowledge.mjs` 的 `readBaseKnowledge`。登记 `module.peripheralBuild` 与任务 `basePackage` 后，使用 `--scope peripheral`，构建时加 `--base-skill-dir <已解包的基础包目录>`。厂商现有入口缺这一检查时，在 `module.build.entry` 指向的脚本中补上，并测试误选另一版本或同版本内容被修改的输入会失败。

候选归档携带基础包原始清单 `references/knowledge/base-package-manifest.json`，`coverage.json` 记录绑定。复核、打包与 Studio 安装重新核对继承文件和基础包指纹。产品、封装、引脚、时钟、共享资源和生成 profile 直接继承。专项入口、范围、证据索引和目标实例的参数关联随专项生成，原始文档片段可追加。

## 生成候选和复核批次

仓内具备对应解析、构建与发布入口后，从仓根按以下顺序运行。这里的 `prepare.mjs` 每次接受一个料号、封装和任务。跨料号或封装时，按组合运行、核对并保留回执。把尖括号内的占位值替换为实际参数，同一轮使用同一运行目录与候选目录。

通用打包入口接收一个任务的运行目录和确认记录。使用该入口时，以本次确认过的单个新增组合为专项范围，保留基础包已有覆盖。要在同一归档声明多个新增组合，厂商先在仓内发布入口核对所有组合的回执和确认，确保它们都绑定同一候选指纹。

```text
node tools/vendor-knowledge/prepare.mjs --series <series> --scope peripheral --part <料号> --package <封装> --task <任务ID> --sources-root <原件目录> --run-dir <新运行目录>
pnpm knowledge:build --series <series> --scope peripheral --base-skill-dir <基础包目录> --sources-root <原件目录> --run-dir <运行目录>
pnpm knowledge:verify --series <series> --scope peripheral --skill-dir <候选目录>
node tools/vendor-knowledge/review.mjs --series <series> --run-dir <运行目录> --skill-dir <候选目录>
pnpm review:serve
```

## 核对发布范围

对候选根目录中的 `query.cjs` 传入实际 `packageId`、`packageVersion`、`device`、`package` 和所查 `action`，外设查询另传原厂 `instance`。从根清单取绑定值。专项以 `coverage`、`parameters`、`guide` 检查范围、实际选档和指南路径。包声明配置投影或计算时，再测试 `peripheral_config`、`peripheral_fields` 或 `calculate` 中已声明的动作。用 `pins` 检查所需信号和 `emptySignals`，用 `rcc`、`nvic`、`dma` 核对该模式所需且已发布的共享资源。

`coverage` 返回 `ok` 表示覆盖记录可读。还需核对记录里的料号、模式和缺口。核对某封装是否缺指定引脚时，给 `pins` 显式传 `signals`，避免尚未核实的模式选值先触发参数错误。同名实例在不同料号上的可用模式与配置投影分别验证。

从候选根目录发起请求。将 `request.json` 换成包含本次实际绑定和输入的请求文件。

```powershell
Get-Content -Raw -Encoding utf8 request.json | node query.cjs
```

例如手册字段允许 0–65535，当前工作方式确认从 1 才有效，SDK 例程使用 999。分别登记字段允许范围、当前模式的工程范围和例程实选值，以 1、65535 和 0 的回执验证边界。另一封装缺少必需的路由或触发证据时，仅发布原件已确认的部分，并验证该缺口在对应查询或覆盖记录中可见。

用批次链接核对实际候选、共享资源和原件。把参数、模式边界和差异回执一并交给维护者复核。默认单任务复核示例要求预期引脚和 RCC 路径。新模式缺少必需资源证据时，先将相应组合记录为缺口。若要发布该组合已证实的部分，或内部外设、中间件本身无需这些资源，厂商应先在仓内脚本增加对应的复核范围和回归。复核记录保留缺项及原因，并绑定实际候选与已确认事实。在确认与实际候选一致后执行打包。

```text
node tools/vendor-knowledge/review.mjs --series <series> --run-dir <运行目录> --skill-dir <候选目录> --confirmation <确认文件>
node tools/build/pack-release.mjs --series <series> --scope peripheral --skill-dir <候选目录> --review-run <运行目录> --review-confirmation <确认文件> --review-signature <分离签名> --out <发布目录>
```

候选确认由维护者在独立环境签名，方法见[系列基础包](../../produce-mcu-knowledge/references/series-foundation.md#生成和交接)。合成单任务格式样例保留自身的演示入口。

从归档解包复验包内 `SKILL.md`、引用、清单、版本、指纹和实际查询。保留候选与归档摘要、基础查询对比和本次覆盖的回执。续跑时核对已锁定的基础包、原件摘要和候选指纹。发现共用事实有误时，回到对应的基础任务修订并复核。
