# 最小厂商仓模板、Example 与普冉 F040E 验收计划

**状态**　桌面已接入「知识库 → 新建厂商仓」。独立目录的 Example、建仓与会话衔接的分层测试、Windows 资源隔离打包已验证。真实桌面入口与普冉 PY32F040E 从零制作待验收。

**目标**　根据现有知识设计仓提炼一份可用的最小厂商仓模板。厂商工程师创建仓库后可以直接进入厂商会话，先运行 Example 理解制作和交付，再按本厂手册与 SDK 实现自己的解析和固件工程模板。首轮用同一入口完成普冉 F040E 的制作、安装、工程创建、Keil 编译和一次人工板测。

**依据**　模板交付、实装和工程验证采用本计划。F040E 制作按[系列基础包实施计划](2026-12-07-vendor-series-foundation-plan.md)先验收全系列基础包，再验收板载 USART1 VCP 专项。[产品基线](../../product.md#厂商模式首版)

## 0. 最小样板实测

- 在知识设计仓检出 `sourceRevision` 后运行 `node tools/vendor-knowledge/export-workspace-template.mjs --out build/vendor-workspace-prototype`。知识制作骨架、Viewer、Example、公共脚本、固件模板骨架和普冉参考代码全部取自同一提交的 Git 对象，导出器源码也须与该提交匹配。`0.1.1-prototype` 从设计仓提交 `65ac395` 的干净检出和有本地改动的工作树分别导出，107 个文件的清单字节一致。正式普冉仓在任务 2 的桌面入口创建。
- 从导出目录运行 `pnpm example:verify`，也可直接运行 `node examples/minimal-series/verify.mjs`。样例使用 Node 内置模块。用 Node `24.22.1` 和 pnpm `12.26.0` 两次运行，合成器件 `EXAMPLE-M0 / QFN8` 查询均返回 `PA2`、封装脚号 `2`、`USART1_TX`、`AF1`，归档各包含 20 个文件且 SHA-256 相同。仓外测试逐文件比对 ZIP 与候选包，导出目录的 Viewer 服务可以读取本次批次。运行摘要、归档、批次和工程回执位于 `build/example/run-*/`。
- 工程模块的 `template.json` 初始 `supports` 为空。Example 自带一条支持记录，使用同次候选包的 SDK 和 profile 调用普冉参考生成器，`plan → create → verify` 均成功。profile 需要提供 Core 占位符引用的振荡器参数，MDK 启动汇编需要提供生成器会处理的 `Stack_Size` 和 `Heap_Size`。Example 采用合成复核确认，验收覆盖静态工程生成和归档内容比对。Studio 安装、真实 F040E 资料解析、原生编译和实板测试分别按后续任务执行。
- 桌面固定快照为 `0.1.4-prototype`。108 个文件及清单取自设计仓提交 `0a7f66f0860ec54e4837ed64ec1faad965814077`。新仓复制测试运行了同一 Example。用桌面打包配置和临时应用运行 Windows `dir` 打包，检查了 `app.asar` 外的完整资源、清单和文件摘要。

## 1. 创建一次，得到两个独立模块和一套 Example

```mermaid
flowchart TD
    A["知识库 → 新建厂商仓"] --> B["新 Git 仓 · 打开厂商会话"]
    B --> K["知识制作模块<br/>资料登记 · 公共工具 · Viewer"]
    B --> T["固件工程模板模块<br/>厂商生成器 · Core · IDE 布局"]
    B --> E["Example<br/>样例输入 · 可运行脚本 · 样例知识包"]
    E -.->|学习与自测| K
    E -.->|参考工程模板| T
    K --> P["厂商系列知识包"]
    T --> Q["厂商固件工程模板归档"]
    P --> F["MCU 模式配对 · 新建固件工程"]
    Q --> F
```

| 内容 | 新仓里的职责 |
| --- | --- |
| 知识制作模块 | 根目录提供 `vendor.json`、README、`.gitignore`、依赖清单、系列登记骨架、制作工具和 Viewer。厂商会话为真实系列创建 `knowledge/mcu/<vendor>/<series>/`，维护手册与 SDK 登记、解析与转换适配、测试和复核记录。 |
| 固件工程模板模块 | `vendors/<vendor>/project-generate/` 随仓创建，提供待填写的 `template.json` 和开发说明。可运行参考生成器位于 `examples/minimal-series/reference/`。厂商在本模块实现生成器、Core 和 IDE 布局，实际联调后登记支持组合，按 `template-manifest/1` 独立归档和版本管理。 |
| Example | `examples/minimal-series/` 提供一套合成资料、可运行的解析器和转换器、复核样例、参考固件工程模板及样例知识包。样例用专用厂商、系列与包标识，在仓内临时目录完成构建、打包和候选查询。Studio 实际安装由 F040E 产物验收。 |

**厂商要做的工作**　根据实际资料编写或改写提取逻辑、登记来源并解释硬件差异。解析工具、生成器或通用辅助代码可以复用，复用范围记在系列 README。F040E 的真实解析结果、证据、profile、支持组合及复核记录以新仓当次输入为准。旧仓中的 F040E 数据和 profile 用于核对结构与结果。普冉生成器、Core 和 MDK 布局可以从现有设计仓提取为参考，其他厂商选择是否采用其中的代码。

## 2. 实施与阶段验收

### 任务 0　确认首轮范围并同步基线

- [x] 更新[厂商模式首版](../../product.md#厂商模式首版)和关联设计中的入口与验收边界。首轮包含模板建仓、Example、F040E 安装与锁包、两个工程验证版本隔离，以及一个新建固件工程的 Keil 编译和人工串口收发。新例程自动生成、自动实板验证和交付复现沿用后续阶段范围。
- [ ] 首轮分别记录可运行 Example、可用 F040E 知识包和可生成固件工程的证据。第二家厂商的实际接入以普冉完整验收为前提。

**首版实现范围**　模板采用固定随包快照，资料准备采用仓内本地目录，系列登记由 Skill 按 Example 指导并复用现有入口校验。快照升级、外部资料目录授权和多解释器管理按实际使用需求另议。

### 任务 1　从现有设计仓提炼最小模板和可运行 Example

**落点**　设计仓的 `templates/vendor-knowledge/v1/`、`tools/vendor-knowledge/`、`tools/build/`、`tools/query/`、`viewer/` 和普冉已有的 `vendors/puya/project-generate/`。增加模板导出、版本清单和离线测试。

- [x] 导出两个模块的最小骨架、Viewer 与 Example。README 提供首跑命令。导出的 Puya 参考代码随附原许可和来源说明，纳入样板文件清单。
- [x] 从导出目录运行 `pnpm example:verify`。用合成表格和示例确认记录驱动已有制作脚本，在忽略目录 `build/example/run-*/` 生成候选包、Viewer 批次、ZIP 和工程静态回执。调用候选 `query.cjs` 比对预期，并检验 ZIP 与候选内容一致。真实安装、工程绑定和原生编译在任务 3/4 验收。
- [x] 将一页 `docs/vendor-production.md` 纳入导出快照。厂商会话首次制作知识包或工程模板时由 [制作 Skill](../../../apps/agent-host/resources/vendor-skills/produce-mcu-knowledge/SKILL.md) 引导读取。指南定义两个模块的输入、交付和验证方式，SDK 目录登记沿用 Example 的文件清单和树摘要。
- [x] Skill 按示例引导厂商创建实际系列登记和脚本。优先复用现有 `prepare`、构建和校验入口，给出缺失的来源、任务或脚本路径。公共打包脚本的审核登记通过 `--reviews` 或 `KNOWLEDGE_REVIEWS` 显式指定，默认运行在独立厂商仓。
- [x] 用 `mcu-vendor-workspace-template/1` 清单记录导出快照，包含 `format`、`version`、`sourceRevision`、`toolsInterfaceVersion` 和 `files[]`。每个文件给出相对路径、大小与 SHA-256。复跑 `sourceRevision` 的干净检出，逐文件核对快照清单。回归验证工作树里的文件改动和未跟踪文件对快照无影响，修改过的导出器会被拒绝。
- [x] Harness 固定清单摘要和源修订，用版本化资源交付快照。打包和创建共用快照校验，核对文件集合、字节、路径和链接。用隔离副本分别删除必需文件、追加文件、修改文件字节、制造越界路径、符号链接及大小写冲突，断言拒绝并报告对应路径。
- [x] `vendor.json` 占位身份纳入输入快照校验。建仓时写入实际厂商身份，保留输入清单，创建回执同时返回快照版本、源修订和摘要。工作区工具接口和 `template-manifest/1` 分别校验。固件模板与知识包各自发版，实际配对和锁包在任务 3/4 验收。
- [x] 按固定修订与摘要接入快照资源。导出侧需要 Node 和 Git，Example 直接运行只依赖 Node。样板 README 记录实测版本。发布构建采用根 `package.json` 声明的运行时版本，F040E PDF 工具检查随真实解析实施，见任务 3。

**通过条件**　独立目录能运行 Example 并得到样例归档和正确查询，参考生成器能产出静态校验回执。设计仓运行 `pnpm knowledge:template:test`、`pnpm assets:test`、`pnpm generator:test`。删掉任一必需文件或修改其字节时，快照检查定位失败文件。

### 任务 2　从桌面建仓并打开厂商会话

**落点**　[知识库页面](../../../apps/desktop/renderer/src/mcu/KnowledgePackagesPage.tsx)、[工作区衔接](../../../apps/desktop/renderer/src/mcu/register-knowledge-panel.tsx)、[建仓服务](../../../apps/desktop/src/vendor-workspace-creation.ts)、[Main IPC](../../../apps/desktop/src/vendor-workspace-ipc.ts)、[preload](../../../apps/desktop/src/preload.cts)和[打包脚本](../../../scripts/desktop-pack.mjs)。

- [x] 表单只收厂商显示名、厂商 ID 和父目录，创建前展示目标目录。Main 将原生目录选择与调用窗口绑定，通过 `desktop:vendor-workspace-create` 校验提交的 `{ vendorId, name, parentDirectory }`，返回项目路径、快照来源和 Git 状态。所有有效厂商 ID 使用同一套骨架与 Example。
- [x] 内置快照放在 `apps/desktop/resources/vendor-workspace-template/v1/`。`desktop-pack.mjs` 校验后暂存，`electron-builder.config.mjs` 通过 `extraResources` 交付。隔离打包复核了 `app.asar` 外的完整文件集合。
- [x] 解包合成工程模板归档并调用 `inspectTemplate`，检查 `template-manifest/1` 的 `skill`、`generator`、支持组合、文件摘要与入口。Example 继续用参考 CLI 验证生成路径，实际 F040E 归档在任务 4 走同一校验。
- [x] 复核快照后在父目录暂存，排他创建目标目录后发布。测试库覆盖同一目标并发、Windows 保留名、父路径替换、授权变化、写入失败和发布中断后的清理与重试。
- [x] 厂商仓复用底层 `git init` 独立建仓，保留模板 `.gitignore` 的字节。测试父仓嵌套、Git 缺失、超时和失败。Git 不可用时显示具体状态，独立 Git 仓作为普冉终验依据。
- [x] 工作区打开接口传入 `knowledge` 并等待 Host 确认。在全局默认 `mcu` 且模型尚不可用的情况下，Host 将预设写入刚创建的空白会话，重启后可恢复。创建成功而打开失败时，从原回执重试。第一条消息由用户发送。
- [ ] 在真实桌面上走一遍「新建厂商仓 → 厂商会话 → 运行 Example」，在任务 3 以新普冉仓完成。

**通过条件**　两个模块和 Example 均在新仓，目录归属和预设正确，失败后可以继续。跑新增 Main/表单测试及 `pnpm exec vitest run apps/desktop/tests/project-git.test.ts apps/desktop/tests/workspace-ipc.test.ts apps/desktop/renderer/tests/register-knowledge-panel.test.tsx tests/desktop-pack-files.test.ts`，并按[检查矩阵](../../testing.md#测试与检查)运行类型、构建、DSH 构建与文档检查。

### 任务 3　在新会话制作普冉 F040E 并验证版本隔离

**落点**　新普冉仓的 `knowledge/mcu/puya/py32f040e/` 和随包 [制作 Skill](../../../apps/agent-host/resources/vendor-skills/produce-mcu-knowledge/SKILL.md)。目标为 `PY32F040R1BT7-E / LQFP64`，板卡 `PY32F040R1xT_START_V2.0`，原厂 SDK V1.1.1。[试点资料](../specs/2026-12-06-vendor-knowledge-production-design.md#f040e-试点输入)

- [ ] 首条消息从新普冉仓请求制作 F040E 知识包和工程模板。检查会话先读取制作指南，再说明资料和版本、整表与外设覆盖、解析入口、首个支持组合及各自验收。单独请求制作工程模板时，应进入同一 Skill 的模板流程并核实 SDK 与 profile。
- [ ] 用户将试点使用的手册、SDK 和网表复制到新仓中被 Git 忽略的 `inputs/raw/`，保留资料的相对目录。制作 Skill 将 `--sources-root` 指向该仓内目录，按现有工作区权限执行，来源登记使用相对路径、版本和摘要。脚本从这个目录读取资料，运行产物写到单独的运行目录。
- [ ] 用户按 README 用 `python -m venv .venv` 准备仓内环境并安装 PyMuPDF。首轮 Windows 的公共 PDF 工具和 F040E 解析脚本统一从新仓根定位 `.venv/Scripts/python.exe`，调用同一解释器，省去激活步骤。正式解析前用同一调用路径检查解释器并试读登记的 PDF，缺项时报告路径或缺少的包。优先沿用可用的 WPS 单 Sheet 路径，并保留 PyMuPDF 回退。
- [ ] 在新会话登记实际手册与 SDK，按系列基础包计划完成产品整表、全部封装脚位与 AF、完整时钟、共享资源和 profile。基础包验收后登记板卡资料，核对 LQFP64 的 USART1 VCP 接线、时钟和 SDK 依据。保存请求、原件版本与摘要、实际解析路径和输出。缺证或工具失败按对应字段或表定位补证。
- [ ] 由本次原厂 SDK、手册和官方 MDK 工程形成 F040E profile，包含内存、启动、链接、器件名、器件 Pack 与所需源文件。按 `supports[]` 使用本次候选的 SDK 和 profile 跑工程生成预检，检查 Core 需要的振荡器参数、启动汇编中的栈与堆定义、实际 SDK 文件与目标组合。若生成验收需要更多 SDK 文件，按 SDK 来源和分发范围纳入。变更候选内容时重新生成批次和确认。
- [ ] 检查生成回执中的每条 warning。使用 `driverCopy: all` 时核对随工程交付的源文件范围并记录理由。要求应用指定时钟时，须在生成的时钟初始化中核对实际配置，出现 `request.clock is recorded but not applied` 时预检失败。选用模板默认时钟时，从原厂工程和板卡条件核对生成值并留存依据。
- [ ] 同一会话打开 Viewer，请维护者复核，接收当前批次的确认后打包。做缺证补齐、旧确认失效、错误料号或封装三项负向对照。与 F072E 的独立包做同一具体查询和跨系列错配回归。旧仓记录用于对照。
- [ ] MCU 模式安装并用工程 A 锁定本次 F040E 的首个已复核版本。完成一处有原厂依据的修订，发出第二个已复核版本，使用工程 B 锁定它。验证 A 继续查询首个版本，B 查询到修订项。保存两个工程锁、版本、内容指纹和实际查询回执。两个工程中的一份可使用任务 4 新建的固件工程。

**通过条件**　首个 F040E 包经复核并能按工程锁查询后，即可用它开始任务 4。首轮收口还需真实会话记录、F072E 查询回归和两个工程的版本隔离证据。缺少真实模型、人工复核或原件时，分别记录该环节尚待验收。

### 任务 4　独立归档工程模板，创建固件并人工验收

**落点**　新普冉仓的 `vendors/puya/project-generate/`、`tools/build/pack-studio-assets.mjs`。Harness 使用现有资源库与 `studio-project-runtime` 的创建服务。

- [ ] 用参考实现填写实际普冉模板模块，登记 `PY32F040R1BT7-E / LQFP64 / HAL / MDK-ARM / SDK 1.1.1`。把 `pack-studio-assets.mjs` 和所需归档依赖纳入正式快照。拟增加布尔开关 `--single-series`，配合 `--series mcu/puya/py32f040e --skill-dir <候选目录> --review-run <运行目录> --review-confirmation <确认文件> --out <本地交付目录>`。该路径直接从已复核的候选读取知识清单、SDK 与 profile，仅选本系列的 `supports[]`，输出两份归档、目录和预检回执。现有打包器对源码 `data/manifest.json` 的读取属于当前 F072E 路径，新入口按候选目录验证。默认 F072E 路径继续跑原回归。
- [ ] 在临时资源库使用两种真实归档跑 `plan → create → verify`。知识包用现有本地导入，工程模板在 `KnowledgePackagesPage` 提供本地归档动作，沿用现有桌面桥、预览确认与 `TemplateStore.install`。扩展 `apps/desktop/tests/studio-project-runtime.test.ts` 的 `MCU_STUDIO_ASSETS_LOCAL_RELEASE` 用例，以 F040E 本地交付目录验证实际归档配对与生成，同时保留 F072E 夹具回归。设计仓运行 `pnpm generator:test` 与 `pnpm assets:test`。
- [ ] 用 MCU Studio 新建工程，核对 `mcustudio.json` 锁定的两个资源、器件和支持组合。确认本机 UV4、器件 Pack、板卡、探针和实际串口，再用生成的 `.uvprojx` 及其实际 target 调用原生 Keil 构建。留存编译输入、退出码、日志、产物及镜像 SHA-256。
- [ ] 按板卡指南第 9 页核对 PA9/PA10 AF1 与 PY-LINK VCP 接线，为 USART1 使用本次新验收例程和 Keil 目标。人工烧录本次镜像并复位，选择实际 VCP 的 COM 口，使用 115200 8N1，发送本次记录的 12 字节标记，5 秒内核对原样回显及预期结束提示。旧 COM3 和 `PINGF040E001` 回执用于外接 USB 转 TTL 的 USART2 回归。设备、编译器或探针缺失时记录待验证项，环境恢复后以同一镜像重试。桌面真实窗口与模型验收按[测试执行规则](../../testing.md#测试与检查)运行。

**通过条件**　真实新建工程经原生编译，与人工实板收发记录指向同一固件产物。复跑建仓到安装、创建与编译路径，活动仓的脚本和版本都来自本次交付。该记录作为接入其他厂商时的工作范例。
