# Agent 运行时选型调研：DSH / Pi-Agent / DeepAgents / 自研

> 日期：2026-11-09 ｜ 目的：为"通用 MCU 开发 Agent"选定宿主运行时
> 依据：一篇 2026-08 的源码级多案例研究（正好对比这三个 harness）+ 本机四个仓库实测

## 0. 结论先行（TL;DR）

**推荐：DSH 做宿主（壳+运行时），领域能力做 bundle/MCP 插件。**
不推荐从零自研（除非要"外部可验证性"这个差异化），不推荐 DeepAgents（Python 生态与 MCU 桌面端不匹配，且它在"做减法"）。

但有一个**反直觉的关键发现**，见 §4：三个成熟 harness 已经**架构趋同**，差别不在"谁的循环更好"，而在**附带的生态与分发方式**。所以选型真正该看的是"生态与集成成本"，不是"架构先进程度"。

---

## 1. 一个决定性的事实来源

2026-08 的论文 [《The Empire, Long Divided, Must Unite: Architectural Convergence in Three LLM Agent Harnesses》](https://arxiv.org/html/2608.23953v1)（arXiv:2608.23953）恰好**源码级对比了深寻 DSH、Pi、DeepAgents 三个 harness**。核心结论：

> **三个哲学完全相反的 harness，都收敛到了同一个"五要素中间形态"：**
> 1. **商品化的循环**（小、可读、或干脆委托出去）——pi 796 行、dsh 515 行、deepagents 根本不自己写（委托 LangGraph）
> 2. **只追加、可回放的会话记录**
> 3. **模型怪癖数据化**（不是写死在条件分支里）
> 4. **上下文渐进披露**（只给名字+描述+路径，按需读正文）
> 5. **显式扩展缝**（中间件 / 事件总线 / 服务定位器，风格不同但都有）
>
> **且三者唯一的"都缺席"维度是：外部可验证性（第三方可核验、防篡改的记录）。**

**这对你的选型意味着什么：**
- 你**不该**为了"哪个循环更好"去选型——它们的循环已经是同一形态；
- 你**该**为了"生态/集成/分发/可维护性"去选型；
- 如果你未来要做"可信生成 + 可审计"（provenance，正好是 MCU 工业场景可能要的），**三个都没有**，这反而是自研或二次开发的**差异化机会**（见 §5）。

---

## 2. 四者逐项对比

| 维度 | DSH（DeepSeek） | Pi-Agent（pi-mono） | DeepAgents（LangChain） | 自研（你的 agent-engine） |
|---|---|---|---|---|
| **语言/生态** | TypeScript / 230 插件 monorepo | TypeScript / 7 包 monorepo，17 家 LLM | **Python**（也有 JS 版） | TypeScript |
| **哲学** | 一切皆插件（服务定位器） | 激进极简，核心 4 工具 + 300 token 提示词 | 电池全包（batteries-included），中间件栈 | 按书自研，照 DSH 对齐 |
| **循环** | 515 行 driver，本身是配置行 | 796 行，循环里无 try/catch | 不自带，委托 LangGraph | 有（runLoop 15230B） |
| **会话记录** | **最强**：事件溯源 + 运行时断言"看到即可重建" | 中：append-only entries + registers | 弱：delta-channel + 压缩视图 | 自研（compress 五层管线）|
| **沙箱** | **有**（bwrap/Landlock，失败即抛错不降级） | **故意没有**（"containerise yourself"） | 部分（权限 + HITL + 付费远程） | 有 policy/untrusted 模块 |
| **扩展/插件** | **最成熟**：bundle/profile/patch + 插件市场 | 事件总线 + registry + 扩展 | 中间件/后端/profile 三轴 | 手写 |
| **桌面壳** | **自带 Electron 桌面端 + 官方打包链路**（实测：`package:desktop:win:x64` → NSIS） | TUI 为主，无现成桌面壳 | 无 | 你已有 Electron（assistant）|
| **License** | MIT（源码可见） | MIT | MIT | 自有 |
| **可验证性（第三方审计）** | 无（只有运维级可重建） | 无 | 无 | 无（但你可加） |

---

## 3. 关键实测（本机，2026-11-09）

| 事实 | 结论 |
|---|---|
| DSH 有官方 Windows 打包链路（electron-builder 26 → NSIS） | ✅ 打 exe 可行 |
| `productName` 硬编码，无 env 开关；`patches/` 只管第三方 npm 包 | ⚠️ 品牌化只能薄入口覆盖 |
| 独立 `DSH_HOME` + 自定义 profile + MCP `insert` 挂载 | ✅ 端到端验证通过（MCP 进程真被拉起）|
| 你现在这个 GUI 就是 `DeepSeek Harness.exe` | 单实例锁，**无法并存第二个 desktop 实例** |
| 打 exe 需补 VS Build Tools + Windows SDK + pnpm install | ❌ 本机缺，要几 GB |

你的 `agent-engine` 实况：**5305 行 / 22 测试文件 / 192 测试 / S0–S7 完成，S8 仅适配层**。这是一个真实可用的自研 Harness，不是原型。

---

## 4. 四个选项的诚实评估

### DSH（推荐做宿主）
**优势**
- **唯一自带完整桌面壳 + 官方打包链路 + 插件市场 + MCP 生态**——你要的"桌面端 Agent"它全有；
- 一切皆插件，领域能力（知识 MCP、Keil/生成工具）以 bundle 形式挂载，**不动核心**；
- 会话记录最强（事件溯源），沙箱最好（失败即抛不降级），工程质量高；
- **中文生态 + 你已经在用**（这个对话界面就是它），学习成本最低。

**劣势**
- TypeScript 生态，Python 的知识抽取管线要通过 **MCP（stdio/HTTP）**桥接（已验证可行）；
- 品牌化要薄入口改（已验证方法）；
- 体积大（230 插件 monorepo），理解成本高；
- 上游升级要跟版本（薄入口策略能缓解）。

### Pi-Agent（极简，适合"只要一个能跑的 agent 内核"）
**优势**
- 最小可读（796 行循环），扩展成本低，17 家 LLM，MIT；
- 在公开对比里 **Pi + DeepSeek 跑分不错**（但那是编码任务，不代表 MCU 场景）；
- 适合嵌入到你自己的壳里，不背生态包袱。

**劣势**
- **没有现成桌面壳**（TUI 为主），要自己包 Electron；
- **没有插件市场/分发体系**，你要自己造；
- 激进极简 = 上下文管理、会话记录都偏"手动"，**长时任务耐久性不如 DSH/DeepAgents**（论文原话：pi 正在"accreting durable infrastructure"，即还在补耐久性）。

### DeepAgents（电池全包，但方向相反）
**优势**
- 上下文管理自动（四层压缩），子 agent 隔离做得好，开箱即用；
- LangChain 生态，Python 原生——**如果你团队是 Python 栈，这是首选**。

**劣势**
- **论文指出它在"做减法"**（撤销自带提示词、去掉默认规划），即它在向 pi 靠拢——说明"电池全包"的卖点在消退；
- **Python 为主**，与你的 MCU 桌面端（Electron/TS）、已装 DSH 不匹配；
- 无桌面壳；
- 依赖 LangGraph，调试链路长。

### 自研（你的 agent-engine）
**优势**
- **完全可控**，你已投入 5305 行 / 192 测试，S0–S7 完整；
- **可以补上"外部可验证性"这个三个 harness 都没有的维度**——这正是论文说的下一个竞争轴；
- 无上游升级负担。

**劣势**
- **你正在重复造一个已经被造了三次的轮子**——论文的核心忠告就是"adopt the settled shapes, don't defend your own version"（采用已定型的形态，别再自己维护一份）；
- 桌面壳、打包、插件市场、MCP 生态、模型怪癖目录……**这些都要自己补**，工程量巨大；
- S8 还没接线，压缩没接进 runLoop，`store/` 未实现——**离可交付还有距离**；
- 一个人维护一个 harness，长期成本极高。

---

## 5. 反直觉的关键点：差异化在哪

论文最重要的判断：
> **三个 harness 唯一"都缺席"的维度是"外部可验证性"——而这对 provenance-sensitive 领域（如工业 MCU 固件生成）恰恰是刚需。**

**这意味着：**
- 如果你只做"能生成代码的 Agent"，**DSH 直接拿来用最划算**（它已经收敛到最优形态）；
- 如果你要做**差异化**（比如"每条生成代码都能被第三方审计、防篡改追溯到手册某行"），**这是三个 harness 的空白，值得你在 DSH 之上二次开发**——而且和你已经确定的"强依赖 facts 证据链"完美契合。

**所以最优解很可能是：DSH 做宿主 + 你在"可验证性"这一层做深。** 既有现成的壳和运行时，又在空白维度上建立护城河。

---

## 6. 决策矩阵（按你的实际约束打分）

| 你的约束 | DSH | Pi | DeepAgents | 自研 |
|---|---|---|---|---|
| 要桌面端（自己品牌 exe） | ★★★★★（自带+官方打包） | ★★（自己包） | ★（无） | ★★★（已有 Electron）|
| 要挂 MCU 领域能力（MCP/知识库） | ★★★★★（MCP 生态成熟） | ★★★（可挂但自己造） | ★★★（有 MCP） | ★★（自己造）|
| Python 知识管线集成 | ★★★★（MCP 桥，已验证） | ★★★ | ★★★★★（同栈） | ★★★ |
| 学习/维护成本低 | ★★★（已在用） | ★★★★ | ★★（LangGraph） | ★（全自己扛）|
| 长期可维护（不背包袱） | ★★★（跟上游） | ★★★★ | ★★★ | ★★ |
| 差异化空间（可验证性） | ★★★★★（空白等你填） | ★★★★ | ★★★★ | ★★★★★ |
| **总分** | **最优** | 次优 | 中 | 高风险 |

---

## 7. 我的建议（分场景）

### 场景 A：先做出来能用的产品（推荐）
**DSH 做宿主 + 领域能力做 MCP/bundle + 你只深耕"可验证性"这一层。**
- 理由：壳/打包/插件/沙箱/会话全是现成的；你只需写你的 MCU 知识 MCP + 生成工具；
- 你的 `agent-engine` 沉淀（上下文压缩、状态栏、注入防御）可以作为**知识资产**，但**不必成为独立运行时**（避免第 4 个运行时打架）。

### 场景 B：如果团队是 Python 主导
**DeepAgents** 是最顺的（同栈），但**要放弃桌面壳**（得自己包 Electron 或做 Web）。
- 不推荐和 DSH 混用（双运行时）。

### 场景 C：如果只想要一个极小内核嵌进自有壳
**Pi-Agent** 最合适，但你得自己补：桌面壳、插件分发、长时任务耐久性。

### 场景 D：自研（仅在这些条件下）
- 你**必须**要"外部可验证/防篡改审计"作为核心卖点（工业合规场景）；
- 或你要深度定制到任何框架都满足不了；
- 且你有**专职人力长期维护**。
- 否则：**别自研**——论文明确说这是在重付三次学费。

---

## 8. 待你拍板

1. **产品定位**：是"通用 MCU 开发 Agent"（那 DSH 最省）还是"可审计的 MCU 生成"（那 DSH+可验证层最有护城河）？
2. **团队栈**：你/团队更熟 TS 还是 Python？（决定 DSH vs DeepAgents）
3. **自研的既有投入**：`agent-engine` 5305 行，你是想**继续把它做成独立运行时**，还是**把它当技术资产冻结、只取思维**？（这是最大的沉没成本决策）

---

## 附：本文引用
- 三 harness 架构趋同研究：[arXiv:2608.23953](https://arxiv.org/html/2608.23953v1)
- DSH 官方 profile/bundle 架构：[deepseek-harness 架构笔记](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/notes/implemented/architecture/2026-08-05-profile-plugin-bundles.zh.md)
- DeepAgents 官方文档：[LangChain Deep Agents](https://langchain-5e9cc07a.mintlify.app/oss/javascript/deepagents/overview)
- Pi 评测：[Pi (pi-mono) Review](https://github.com/EdwardAThomson/agent-reviews/blob/main/reviews/coding/pi.md)、[Pi vs Claude Code 实测](https://ainewstodaypodcast.com/episodes/pi-agent-vs-claude-code.html)
