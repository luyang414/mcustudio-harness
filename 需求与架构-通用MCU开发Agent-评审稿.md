# 通用 MCU 开发 Agent —— 需求与架构评审稿（v0.1）

> 日期：2026-11-09 ｜ 状态：待评审（本轮只做需求澄清与架构判定，不写代码）
> 已确认的裁决（用户 2026-11-09 拍板）：
> 1. 形态：**全新 DSH 桌面壳，完全独立于现有 mcustudio 软件**
> 2. 准确性：**强依赖 —— facts 证据链 + fail-closed**
> 3. 首发范围：**PY32 全家（已有 13 系列 facts）**
> 4. 第一个动作：**先出本需求/架构文档，评审后再动代码**
> 5. 落地路线：**先 B（官方 DSH + 自定义 profile）验证功能，再 A'（薄入口改品牌）打 exe**
> 6. 品牌：产品名必须是自己的（如 McuStudio），**用薄入口覆盖，不改 DSH 源码本体**
> 7. 隔离：**不用 `~/.dsh`**，所有验证/产品数据放在独立 `DSH_HOME`（已验证可行）

> **v0.2 更新（2026-11-09 下午）**：已对 DSH 源码 `D:\WorkSpace\deepseek-harness` 与运行时做实测，§10 记录四项验证结论。R1 风险已解除（DSH 有官方 Windows 打包链路）。
>
> **v0.3 更新（2026-11-09 傍晚）**：按「联网查官方发布资料 + 深挖本机源码」两路交叉复核，修正 §10.1～10.3 三处引用偏差，并补入此前遗漏的结论（§10.10）：① 品牌化远不止改 `productName`（完整清单见 §10.3）；② Desktop 独占保留的 `profiles/desktop`，B 阶段的 `mcu-studio` profile **不会自动随 exe 分发**（R7）；③ MIT 商标合规要求；④ 版本策略；另新增候选路线 C。核实证据见 §10.9。结论主方向未变：**功能开发不需要 DSH 源码，只有打自己品牌的 exe 才需要 checkout 源码跑官方打包脚本。**
>
> 注：§10.7/§10.8 为并行会话追加的执行记录与最佳实践，v0.3 新增内容顺延为 §10.9/§10.10，未改动前两节。

> **v0.3 关键澄清（2026-11-09 晚）—— 两件事必须分开，别再混：**
>
> | 目标 | 是否需要源码 + 构建工具 | 机制 |
> |---|---|---|
> | **给自己的 Agent 加能力**（MCP/工具/提示词/技能） | **不需要** | profile + bundle + patch（往 `$DSH_HOME/profiles/<name>/` 加文件即可，甚至无需编译） |
> | **要有自己品牌的 exe** | **需要**（完整源码 + `pnpm install` + VS C++ Build Tools + Windows SDK + `.env.windows` 配置） | `package:desktop:win:x64`（electron-builder 26 → NSIS） |
>
> - 写 bundle（npm 包）第 5-6 步需 `pnpm build` 编**你自己的小插件**，不是编 DSH 整个仓库，**不需要 VS Build Tools**。
> - 结论（用户 2026-11-09 确认）：**"要做自有品牌 = 必须打包 exe = 必须完整工具链"，这是硬约束，不是选择。**
> - 官方最佳实践依据：[profile-plugin-bundles 架构笔记](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/notes/implemented/architecture/2026-08-05-profile-plugin-bundles.zh.md)（"一切功能都是插件，以普通 npm 包形式交付，按 profile 安装，无需在仓库中为每种部署形态各留一行"）。

---

## 0. 一句话定义

做一个基于 DSH 的桌面 Agent：**用户提供芯片资料（数据手册 / 参考手册 / SDK）→ Agent 建本地知识库（facts + RAG + MCP）→ Agent 调 MCP 配置外设并生成可编译工程**，全流程以“每条事实可追溯到源文件行列/单元格”为可信底线，不依赖现有 mcustudio 模板配置。

---

## 1. 现有资产盘点（决定“复用 vs 重写”）

以下结论均基于 2026-11-09 对四个本地仓库的实际代码核对，不是推测。

### 1.1 已可直接复用的（新软件的地基）

| 资产 | 位置 | 成熟度证据 | 新软件里怎么用 |
|---|---|---|---|
| **知识抽取管线** | `D:\WorkSpace\AI\chip-knowledge-research`（Python） | 13 个 PY32 系列已真实产出 `chip-bundle.json`（79–113KB/型号）；`facts/` 下 50+ 模块（clock_extract 122K、clock_resolve 50K、gpio_af 29K、template_contract 28K…） | 直接作为“资料→facts”引擎，**不改写** |
| **MCP 知识服务** | 同上 `service/server.py`（FastMCP） | 已注册 **19 个工具**：`list_chips/get_pinout/resolve_af/resolve_clock/list_peripherals/resolve_register/get_register_structure/hybrid_search/search_text/search_semantic/query_products/series_summary/get_part_detail…` | 新 Agent 的**核心工具层**，直接调用 |
| **证据链 / fail-closed** | 同上 `facts/artifact_contract.py`、`provenance.py`、`creation_readiness.py`、`facts-manifest.json` | `facts-manifest.json` 是 generation 边界；required files 11 项；AF 绑定 fail-closed；evidence 携带 source path + 行列/单元格坐标 | **强依赖准确性的物理落点**（见 §4） |
| **Keil 命令行构建** | `D:\WorkSpace\mcu\mcu-studio-auto-test\src\keilBuilder.ts` | 已实现 `UV4/-b -j0 -o log`、日志解析、AC5/AC6 校验、warning-only 判成功 | 生成代码的**编译级验收** |
| **静态配置校验 + 变异自检** | 同上 `src/verify/`（symbolChecker / configVerifier / mutationOperators） | 双层校验 + 6 类变异注入断言必红 | 生成代码的**语义级验收**（静态） |

### 1.2 可复用但有硬约束的

| 资产 | 约束（写在它自己的 AGENTS.md 里） | 对产品的影响 |
|---|---|---|
| WPS 解析引擎 | 需 WPS 已登录 + 会员配额；`pdf2excel` 共享 GUI 配额 | **“全自动零人工”不成立**：新系列接入必须有人工闸口 |
| 系列解析白名单 | 当前仅 13 系列；新增需用户确认后更新 `PARSING_WHITELIST` | “任意厂商任意型号”是流程可行、**不是免审核** |
| SDK AF 绑定 | 缺 SDK 时跳过绑定；AF↔SDK 对应关系就无法校验 | 缺 SDK 的型号，生成代码可信度**降级**（要显式标注） |

### 1.3 明确不复用的（避免重复造轮子 / 避免运行时打架）

| 资产 | 为什么不复用 |
|---|---|
| `mcustudio_desktop`（Electron + assistant/LangGraph + agent-engine 自研内核） | 用户已裁决**完全独立于现有软件**；且引入它会变成“第四个运行时” |
| `chip-template-generate-v2` 的 v2/v3 模板体系 | 用户明确要**省去模板配置**；但注意它的 facts 契约（`template_contract.py`）与知识侧共享，**只复用契约，不复用模板引擎** |

---

## 2. 关键发现：DSH 不是库，是 profile/plugin 体系（这决定“桌面壳”怎么写）

> 核实自本机 `C:\Users\zgy\AppData\Local\Programs\DeepSeek Harness`：DSH 是一个 Electron 应用（`DeepSeek Harness.exe` + 213MB `app.asar`），通过 `dsh` CLI 以 **profile** 方式启动。

### 2.1 DSH 的真实形态

- `dsh web` → 起一个本地 Web UI 服务（`--host/--port`），当前 GUI 在 `127.0.0.1:8802`；
- `dsh headless "<task>"` → 跑一个任务、打印结果、退出（`--json` 出结构化事件、`--session-id` 续会话）；
- `dsh tui` → 终端 UI；
- **profile = 一个 `package.json` 的 `dsh.profile.bundles` 有序栈 + `cordis.patch.yml` 覆盖层**；
- 本机已有 `desktop` / `web` / `headless` 三个 profile；`desktop` profile 就是“一堆 bundle + patch”。

### 2.2 因此“全新 DSH 桌面壳”的正确做法

**不是重写 Electron，而是：新建一个 DSH profile（如 `mcu-studio`），把 MCU 领域能力做成 bundle / skill / MCP 插件挂进去。**

理由：
1. DSH 自带 Web GUI、文件系统、Harness、Tool/Skill/MCP 机制——**壳是免费的**；
2. 领域能力与壳解耦，模型/壳可换；
3. 与现有 mcustudio 完全独立（独立 profile、独立 DSH_HOME 子目录、独立目录），满足“关联不大”。

> ⚠️ 待评审确认：用户说“DSH 比较火、想单独做桌面端”。需确认“桌面端”是指 **DSH desktop profile 的本地应用体验**，还是要一个**独立安装包（exe）**。若是后者，需评估 DSH 是否支持打包分发（当前未见公开打包路径），这会显著影响工期。

---

## 3. 需求拆解（三条主线 + 边界条件）

### 主线 A：资料 → 本地知识库（复用 chip-knowledge-research）

| 编号 | 需求 | 验收判据（二值/可量化） |
|---|---|---|
| A1 | 用户放入 `{SERIES}/{datasheet,reference,sdk}` | `facts intake` 通过，输出资料体检报告 |
| A2 | 自动解析数据手册/参考手册 | `parse run --parser wps` 产出 `sections/*.md` + `excel/multi.xlsx` |
| A3 | 抽取全型号 facts | `facts run {SERIES} --all` 产出 11 项 required 文件 + `facts-manifest.json` |
| A4 | 证据完整 | 每个 fact 有 source_id + path + 行列/单元格；`facts validate` 全绿 |
| A5 | 注册进 MCP | `service/server.py` 能 `list_chips` 列出新系列型号 |

**边界条件（不可妥协，来自仓库自身 AGENTS.md）：**
- WPS 必须用户已登录；助手不可代替登录；
- 新系列需用户确认后加入白名单；
- 缺 SDK → AF 绑定跳过 → 该型号的 AF/SDK 对应关系**不得推断**。

### 主线 B：知识 → Agent 能力（MCP 工具层）

| 编号 | 需求 | 验收判据 |
|---|---|---|
| B1 | Agent 能通过 MCP 发现知识 | `tools/list` 返回 19 工具 |
| B2 | 能查引脚/复用/时钟/外设/寄存器 | 每类查询对已知型号返回与 facts 一致的结果（gold set 比对） |
| B3 | 检索带出处 | `search_text`/`hybrid_search` 返回 `section_path`+`anchor_path`，不是页码 |

### 主线 C：Agent → 配置外设 → 生成代码 → 验证

| 编号 | 需求 | 验收判据 |
|---|---|---|
| C1 | Agent 读取 facts 生成外设初始化代码 | 生成代码引用的宏/API 与 SDK 头文件对照通过（复用 `symbolChecker`） |
| C2 | 配置兑现 | **生成代码中的寄存器赋值 = facts 声明的 target 值**（静态层，已有 configVerifier） |
| C3 | 编译通过 | `keilBuilder -b` 日志 `0 Error(s)` |
| C4 | 运行时兑现（可选增强） | Keil Simulator `UV4 -d` + INI 断言寄存器值 = facts 值（见 §5，待排期） |

---

## 4. “强依赖准确性”的落地设计（本方案的可信核心）

用户裁决：**强依赖 facts 证据链 + fail-closed**。这不是口号，落在四个接口：

### 4.1 生成侧禁止“凭记忆写寄存器”
- Agent **不得**从自身权重生成寄存器地址/位域值；
- 所有寄存器/复用/时钟值必须**来自 MCP 工具返回的 facts**（`get_register_structure` / `resolve_af` / `resolve_clock`）；
- 实现方式：生成前强制注入一个“facts 上下文块”，生成后校验代码里每个寄存器常量都能在 facts 中找到。

### 4.2 fail-closed 闸门（三层）
1. **事实层**：`facts-manifest.json` 缺失/过期/部分复制 → 拒绝进入生成（复用 `require_verified_facts_manifest`）；
2. **生成层**：symbolCheck 失败 或 configCheck 不兑现 → 该 case 失败，不静默降级；
3. **编译层**：Keil `Error(s) > 0` → 失败，保留现场（log + 源码快照）。

### 4.3 证据可回溯（用户体验层）
- 任意一条生成代码，可点开看到：`源文件 → 章节 → 表格单元格/寄存器行`；
- 无证据的字段，UI 必须**黄条标注“未验证”**，不冒充已验证（复用 `verify-ip-cases` 的 `unverified` 概念）。

### 4.4 已知的“准确性只能用户承担”的边界（要写进产品 UI）
- WPS 解析质量差的扫描版 PDF；
- 缺 SDK 的型号（AF↔SDK 无校验）；
- 参考手册未提供的时钟拓扑；
- 这些情况**显式标注“降级”**，而不是假装准确。

---

## 5. 可选增强：Keil 仿真运行时断言（已验证可行，待排期）

> 已查证：ARM µVision Debug Scripting（INI，C 语法，可读写内存/核心寄存器、设断点、检查状态）；Arm AN307 “Test automation with MDK” 明确用 debug scripts 做自动化读寄存器；`UV4 -d + .ini` 为批处理模式（`RESET → LOG → 读 → LOG OFF → EXIT`），非交互。

- 接入点：`mcu-studio-auto-test` 新增 `simAssert.ts`，`buildKeilProject(-b)` 之后接 `runKeilSimulator(-d)`；
- 三个必复刻的坑：备份/还原 `.uvoptx`（`<tIfile>`）；`UpdateFlashBeforeDebugging=0`；一次一轮批处理；
- 验收：值错位变异 → 仿真断言必红（现在只能编译级红）。

> 注：这属于“可信生成”的增强层，**不是首发必须**；但它是把“用户承担准确性”降为“机器承担”的唯一硬手段，建议紧随主线 C 排期。

---

## 6. 架构建议（待评审）

```
┌─────────────────────────────────────────────┐
│  DSH profile: mcu-studio （全新桌面壳）       │
│  ├── dsh-base / dsh-web-app（壳，复用 DSH）   │
│  ├── skill: mcu-knowledge（怎么用MCP查知识）   │
│  ├── skill: mcu-codegen（配外设→生成）        │
│  ├── mcp: chip-knowledge（19工具，Python）    │
│  └── mcp: keil-build（编译/可选仿真断言）      │
└─────────────────────────────────────────────┘
        │ MCP (stdio / streamable HTTP)
        ▼
┌──────────────────────┐   ┌──────────────────────┐
│ chip-knowledge-       │   │ keil-build / auto-test│
│ research (Python)     │   │ (Node/TS)             │
│ facts + RAG + server  │   │ build + verify        │
└──────────────────────┘   └──────────────────────┘
```

### 6.1 为什么这样切
- **知识侧（Python）不动**：它是最高价值、最难重建的资产；
- **工程侧（TS）不动**：`keilBuilder` + `verify` 已有质量；
- **DSH 只做壳与编排**：不写死任何 MCU 逻辑，靠 skill 描述“何时调哪个 MCP”；
- **三个仓库零侵入**：新软件 = 一个新 profile + 两个 MCP 适配层，现有软件完全不受影响。

### 6.2 与现有 mcustudio 的关系
- **知识层共享**（facts 契约同源），但**不做运行时耦合**；
- 现有软件若要“通过 MCP 改外设配置生成代码”，复用同一个 chip-knowledge MCP 即可；
- 新软件不依赖现有软件的模板引擎。

---

## 7. 风险清单（按概率×影响）

| # | 风险 | 概率 | 影响 | 缓解 |
|---|---|---|---|---|
| R1 | ~~DSH 是否支持独立 exe 打包未确认~~ **已解除** | — | — | 实测 DSH 有官方 `package:desktop:win:x64`（electron-builder 26 → NSIS exe）；R1 改为“构建环境缺 VS Build Tools + Win SDK”（可控） |
| R2 | WPS 配额/登录导致“自动建库”体验断裂 | 高 | 中 | 产品显式提示人工闸口；后续评估替换解析器 |
| R3 | 缺 SDK 型号生成代码可信度降级 | 中 | 高 | UI 黄条“未验证”；fail-closed 不冒充 |
| R4 | facts 抽取规则改动的回归成本 | 中 | 中 | 复用 golden 基线 + `facts validate` |
| R5 | 只做静态校验 → “看起来对但值错” | 中 | 高 | §5 仿真断言（建议紧随） |
| R6 | Agent 幻觉寄存器值 | 中 | 高 | §4.1 强制 facts 上下文 + 生成后校验 |
| R7 | **A' 打 exe 后 `mcu-studio` profile 不随包**（Desktop 独占保留的 `profiles/desktop`，CLI 不能启动） | 高 | 高 | MCU 能力 bundle 化并预装进 desktop profile；A' 立项前先验证「最小 bundle 随 exe 预装」，见 §10.10 ② |
| R8 | 品牌残留 / 商标合规（只改 `productName` 不足；「DeepSeek Harness」是注册商标） | 中 | 中 | 按 §10.3 完整清单清理 + 自有 client UI bundle；保留 `LICENSE` 版权声明与 `THIRD_PARTY_NOTICES.md`，见 §10.10 ① |

---

## 8. 待用户裁决的开放问题（评审通过前必须回答）

> 已裁决（2026-11-09）：~~1 桌面端定义~~ → 要独立品牌 exe；~~2 打包能力~~ → 有官方链路，走 A'；~~4 是否做仿真~~ → 见 §5 待排期。

仍待裁决：

1. **首发是否包含工程骨架生成**（startup/scatter/linker）还是只做外设初始化代码？
2. **是否首发就做 §5 仿真断言**，还是先静态+编译，仿真放 v1.1？
3. **RAG（Qdrant + BGE-M3）是否随首发**：它需要本地 Qdrant + 模型，体量不小；还是首发只走 facts 结构化 + MCP？

---

## 9. 本稿的下一步（评审通过后）

1. 回答 §8 的 3 个开放问题；
2. 依裁决补一份“里程碑 + 验收基线”表；
3. 先做**最小闭环**：PY32 一个型号 → MCP 查 facts → 生成一个外设 → Keil 编译通过；
4. 闭环通了，再谈壳与打包。

---

## 10. 附录：DSH 打包与 profile 机制实测结论（2026-11-09）

> 全部为本机实测，源码目录 `D:\WorkSpace\deepseek-harness`，运行时 `C:\Users\zgy\AppData\Local\Programs\DeepSeek Harness`（DSH 0.2.2-rc.1）。

### 10.1 ✅ 支持独立 Windows exe（NSIS 安装器）
- 官方脚本：仓库根 `package.json:42` 的 `package:desktop:win:x64` / `:unsigned` / `:dir`，转发到 `pnpm --filter @deepseek-ai/dsh-desktop run package:win:x64`；`apps/desktop/package.json` 里对应项名为 `package:win:x64`（v0.2 稿写的位置不准）；
- 打包器：electron-builder 26.17.0 + `@electron/notarize`；Windows target = `nsis`；
- 调用链：`apps/desktop/scripts/package-target.ts:276` 明确传 `--config electron-builder.config.mjs` —— **薄入口就是官方打包的实际入口**（见 §10.3）；
- 产物：`.desktop-build/targets/win-x64/...`。
- **结论：打 exe 可行，不必自己拼装安装器。**

### 10.2 ⚠️ 产品名硬编码，且品牌字符串远不止一处
- `productName` 位置：`apps/desktop/scripts/electron-builder-config.mjs` **第 119 行**（v0.2 稿写 121，121 实为 `copyright`）；
- `DSH_DESKTOP_*` 环境变量去重共 **62 个**，其中**没有 productName**；`.env.windows.example` 只提供 `DSH_DESKTOP_APP_ID=com.deepseek.dsh` 等；
- `patches/` 是 **pnpm 第三方依赖 patch**（exceljs/lexical/app-builder-lib 等），**管不到 workspace 源码**；
- 同一配置工厂里还有 `protocols[0].name`（111）、`artifactName`（123）、macOS `NSMicrophoneUsageDescription`（172）含品牌字样；
- 品牌资源：`installer/locales/*.json`（10 种语言的安装器 UI 文案）、`installer/extract-report.h:117`（解压失败提示）、`resources/icon-windows.png`；
- 应用侧约 48 个文件含品牌字符串 —— 但**官方留了替换 seam**，见 §10.3。

### 10.3 ✅ 薄入口覆盖成立，但「改三个地方就完成品牌化」不成立
`apps/desktop/electron-builder.config.mjs` 是官方**已存在**的 259 字节薄入口（5 行，导出 `createElectronBuilderConfig()`）。不是新建文件，而是替换它的 default export：
```js
import { createElectronBuilderConfig } from './scripts/electron-builder-config.mjs'
export default () => ({
  ...createElectronBuilderConfig(),
  productName: 'McuStudio',
  protocols: [{ name: 'McuStudio', schemes: ['dsh'] }],
  artifactName: 'mcustudio-${version}-${os}-${arch}.${ext}',
})
```
- 上游 `scripts/electron-builder-config.mjs` **一个字节不动**；升级只 `git pull`，此文件几乎不冲突 —— 对 electron-builder 配置字段而言，升级确实不痛；
- 再换 `resources/icon-windows.png` + 设 `DSH_DESKTOP_APP_ID=com.<你的>.mcustudio`；
- **仍需额外处理，否则安装包/界面会残留官方品牌**：① 替换 `installer/locales/*.json` 与 `installer/extract-report.h` 中的产品名（属资源文件，升级会冲突，建议脚本化替换而非手工维护）；② 应用内 UI 品牌按官方设计替换 —— `packages/client/ui-brand-official/README.zh.md` 明写「自有身份的部署不组合本包，而是组合另一个占据侧栏 slot 和 `conversation.hero.frame` 层的包」，`DSH_CLIENT_BUILD_PROFILE != official` 会回退非官方图形，因此应写自己的 client UI bundle 占位，而不是逐文件改那 48 处；③ 桌面「关于」菜单等本地化文案需同步覆盖。
- **结论修正**：薄入口能零侵入覆盖打包配置，但完整品牌化 = 薄入口 + 资源替换 + 自有 client UI bundle，不再是「改 `productName` + 图标 + APP_ID 即完成」。

### 10.4 ✅ B 路线端到端验证通过（独立 DSH_HOME）
- `DSH_HOME` 指向独立目录 `…\.dsh-verify`，**不碰 `~/.dsh`** → 自动建 profiles，正常加载；
- 自定义 profile `mcu-studio` = `package.json`(bundles) + `cordis.patch.yml`(覆盖层)；
- MCP 挂载用 **`insert:` 列表**（`id` 覆盖只改已有条目，新增必须用 insert）；
- **实测：dsh 启动该 profile 时，stderr 打印出我们最小 MCP 的 “mcu-demo MCP started”** —— DSH 真实拉起并连接了 MCP 子进程。
- **结论：B 路线（官方 DSH + 自定义 profile + MCP）完全成立。**

### 10.5 ⚠️ 构建环境现状（A' 前需补齐）
| 依赖 | 本机 | 状态 |
|---|---|---|
| Node 24 / Python / pwsh7 | ✅ 有 | 就绪 |
| pnpm 11.28.5 | 11.1.3 | 用 packageManager 自动装 |
| VS C++ Build Tools | ❌ vswhere 不存在 | **需安装** |
| Windows SDK | ❌ 空 | **需安装** |
| 网络（npm/github/nodejs.org） | ✅ 全 200 | 就绪 |

> A' 打 exe 前必须补装 VS Build Tools + Windows SDK，且首次完整打包耗时较长（半天量级）。

### 10.6 待确认的小问题
- 用 `dsh-base` 单独起的 web profile 未监听端口（需 `@deepseek-ai/dsh-web-app` 等 bundle）→ B 阶段应以官方 `desktop`/`web` profile 为模板复制 bundles 清单，而非只放 `dsh-base`；官方架构文档确认随附模板为 `web` = `dsh-base` + `dsh-web-app`。

### 10.7 ✅ 已执行的品牌化改动（独立 worktree，不污染原仓库）
- 原仓库 `D:\WorkSpace\deepseek-harness` **有未提交改动**，不能直接改；
- 已建独立 worktree：`D:\WorkSpace\deepseek-harness-brand`（分支 `mcustudio-brand-pack`，基于 HEAD `fcc0ad4621`）；
- 已改 `apps/desktop/electron-builder.config.mjs` → 薄入口覆盖 `productName: 'Mcu Studio'`（上游源码零改动）；
- 待办：`pnpm install`（worktree 无 node_modules）→ 补装 VS Build Tools + Windows SDK → 配 `.env.windows` → `package:desktop:win:x64:unsigned`。
- 注意：安装器多语言文案（`de_DE.json` 等 `INSTALLER_*` 串）里仍有 "DeepSeek Harness" 字样，属安装器提示文本，非产品名；如需彻底品牌化需改 locale 文件（可后置）。

### 10.8 官方最佳实践要点（profile/bundle/patch）
- **一切功能都是插件**：模型适配器、工具、会话、Agent Loop 本身都是插件，扩展通常**不需要改核心**；
- **Bundle** = 声明 `dsh.bundle.patch` 的 npm 包；**Profile** = `$DSH_HOME/profiles/<name>/package.json`(`dsh.profile.bundles` 有序列表) + `cordis.patch.yml`；
- **组合顺序**：按 bundles 顺序应用每个 bundle 的 patch → 用户层 → `--patch` overlay；`--dump-config` 与启动走同一条路径；
- **树外插件以普通 npm 包交付**，按 profile 安装，无需为每种部署形态在仓库留行；
- 开发插件标准六步：环境 → 插件工程 → 写 `apply(ctx)`（`inject=['tools']` + `ctx.tools.register`）→ `cordis.yml` 挂载调试 → 打包 bundle → 装进 profile 验证。
- 依据：[官方架构笔记](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/notes/implemented/architecture/2026-08-05-profile-plugin-bundles.zh.md)、[阿里云教程](https://developer.aliyun.com/article/1767673)、[腾讯云系列](https://cloud.tencent.com.cn/developer/article/2742617)。

### 10.9 联网核实结论（2026-11-09，与本机源码交叉比对）

> 本节与 §10.10 为 v0.3 独立复核新增；§10.7/§10.8 为并行会话追加的执行记录与最佳实践，编号顺延保留。

| 官方来源 | 核实到的内容 |
|---|---|
| `github.com/deepseek-ai/deepseek-harness` README.zh.md | 开源 Agent Harness；**MIT**；**开发者预览**且「未来将出现破坏兼容性的变更」；安装 `npx @deepseek-ai/dsh web`；从源码运行 `pnpm install && pnpm run build && pnpm dsh web`；社区插件用 `dsh-plugin` 话题 |
| 官方 `docs/architecture.zh.md` | 原文：**「不存在需要打补丁的特权内核：扩展 dsh 的方式是把插件挂载到其他插件旁边」**；profile = Harness home 中的具名组装，bundle = Cordis 配置行及其代码的分发格式；层顺序 bundles → profile patch → home patch → `--patch`；`dsh --profile web --dump-config` 打印的任一行都可由自己的 patch 替换 |
| 官方 `BRAND_GUIDELINES.zh.md` | 「DeepSeek Harness」是**注册商标**，项目命名避免直接使用完整商标；建议用缩写 **DSH** 体现生态关联；描述性文字可写「基于 DeepSeek Harness 构建」；不得暗示官方背书 |
| 官方文档站 `deepseek-harness.github.io` 首页 | SPA 页面，抓取只返回标题、取不到正文，故以 GitHub 官方仓库文件为准（本机 checkout 的 `.zh.md` 与之逐条一致） |
| 社区实证 | `qihongmu/dsh-plugins` 自述「通过 `dsh` profile 以普通插件方式加载 —— **不改动 DSH 本体**」，用 `dsh plugin --profile web add <bundle>` 安装；另有多个第三方桌面壳项目（见 §10.10 路线 C） |

> **交叉结论**：本地源码/自带中文文档与官方线上仓库一致。**「功能开发不需要 DSH 源码」不是推测，而是官方架构的明确设计**；「只有打自有品牌 exe 才需要 checkout 源码跑官方打包脚本」也不变。

### 10.10 此前遗漏的四项结论（v0.3 新增）

**① 商标与许可证合规（必须进产品清单）**
- MIT 允许改名、修改、再分发，但必须保留原 `LICENSE` 的 DeepSeek 版权声明与 `THIRD_PARTY_NOTICES.md`；
- 官方品牌规范要求产品名**不得**使用完整「DeepSeek Harness」商标，描述里可如实写「基于 DeepSeek Harness 构建」，且不得让用户误以为官方背书；
- 因此「产品名必须是自己的（如 McuStudio）」不仅是用户偏好，**也是合规要求**；它与 §10.3 的品牌残留清理是同一件事，不能只改 `productName` 就宣称完成品牌化。

**② R7：Desktop 的保留 profile 会让 B 阶段成果不自动随 exe 分发**
- `apps/desktop/README.zh.md` §安装归属：Electron **独占** `$DSH_HOME/profiles/desktop`，**CLI 不能启动此 profile**；其 `dsh.profile.bundles` = 内置 bundle + 已启用插件；
- Desktop 用「共享 Web 模板的 bundle 列表」初始化新 profile → B 阶段验证用的 `mcu-studio` 自定义 profile **不会自动进安装包**；
- A' 立项前必须补一个裁决：MCU 能力做成 bundle 后**预装进 desktop profile**（或打包时注入 bundles / 安装后引导用户启用，后者体验断裂）。建议先做「最小 MCU bundle 随 exe 预装」的验证，再谈品牌化。

**③ 候选路线 C：连打包源码都不需要（仅备选）**
- 社区已有多个第三方壳：`Onenightcarnival/deepseek-harness-desktop`（自述 *unofficial packaging of the dsh web UI*）、`libi/dsh-desktop`、`GehrmannMerlin/DeepSeek-harness-Desktop`，做法是自己写 `electron-builder.yml` 包一层、启动 `dsh web` 并显示；
- 优点：完全不 checkout DSH 源码、产品名天然是自己的；缺点：运行时分发、端口/生命周期、自动更新、签名与安装器全要自己维护，且这些项目成熟度未验证；
- 定位为**备选**，不替代已裁决的「先 B、再 A'」主线。

**④ 版本策略**：开发者预览期存在破坏性变更，自己的 bundle 必须声明 `engines.dsh`（如 `>=0.2.0 <0.3.0`），并 pin 住 DSH 版本（本机 0.2.2-rc.1）；升级前先跑最小闭环回归。

