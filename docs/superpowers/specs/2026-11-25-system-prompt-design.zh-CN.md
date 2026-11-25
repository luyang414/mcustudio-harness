# 系统提示词笔记

> 范围：McuStudio Harness coding agent 系统提示词的设计笔记。本文是设计参考，不是需求清单；需求见 `2026-11-25-system-prompt-requirements.md`。

## 1. 语言选择

### 建议

| 层 | 推荐语言 | 理由 |
|---|---|---|
| System prompt 正文 | **英文** | 代码、报错、包名、路径、API 文档、Stack Overflow 都以英文为主。Claude Code 和 Codex 的基座提示词也是英文。英文还能保持技术前缀一致。 |
| 工具定义与参数描述 | **英文** | 工具 schema 属于静态前缀，和 system prompt 一起共享 prompt cache。中文工具描述 + 英文 system prompt 会增加 token 与语义噪声。 |
| 用户可见回复 | **用户的语言** | 增加一条明确规则：用用户的语言回复；代码、命令、路径、标识符、报错原文和 URL 原样保留。 |
| 思考语言 | 除非评估证明有必要，否则不强制 | 有些模型的思考语言和回答语言不同。强制语言可能有副作用；从 prompt-cache 局部性看，技术前缀保持单一语言通常更稳。 |

### 当前问题

当前实现是混搭的：

- `apps/agent-host/src/coding-system-prompt.ts` 是英文；
- `packages/agent-host/src/coding-tools.ts` 中有大量中文工具描述；
- 输出语言通过英文句子 `Communicate in the user's language` 控制。

技术层中英混搭比“全中文”或“全英文”都差：token 化、工具 schema 读取和 prompt-cache 复用都更不可预测。建议技术层统一；如果产品只服务中文用户且模型是中文优化模型，可以评估全中文，但不要混搭。

### 决策规则

1. 默认：技术层英文 + 输出跟随用户语言。
2. 只有在 A/B 评估证明目标模型用中文技术层在工具调用正确率、schema 遵循和指令遵循上更好时，才整体切换中文。
3. 静态前缀中不要用中英双语重复同一条指令。

## 2. Claude Code 的做法

根据公开的第三方还原，Claude Code 的系统提示词按稳定块拼装：

1. 身份和目标。
2. `# System`：输出展示、权限模式、系统标签含义。
3. `# Doing tasks`：任务策略与范围纪律。
4. `# Executing actions with care`：哪些高风险或影响共享状态的操作要先确认。
5. `# Using your tools`：能用专用工具就不要用 shell 命令。
6. `# Tone and style`：简洁回复、不主动用 emoji、使用 `file_path:line_number` 引用。
7. `# Output efficiency`：输出要短。
8. 会话相关块：当前工具指引、auto memory、环境（工作目录、操作系统、模型、语言）。

可借鉴技巧：

- **静态前缀 vs 会话后缀**：固定身份和工具规则保持稳定；环境与会话细节变化。
- **动态区块可以移出 system prompt**：Claude SDK 文档提供 `excludeDynamicSections`，把每用户上下文（memory 路径、工作目录、平台、shell、OS）移动到第一条 user 消息，系统提示只保留静态预设，从而跨用户共享 prompt cache。见 [Claude Agent SDK 文档](https://code.claude.com/docs/zh-CN/agent-sdk/modifying-system-prompts#decide-on-a-starting-point)。
- **工具纪律**：优先 Read/Edit/Write/Glob/Grep，而不是 `cat`/`sed`/`grep`/`find`；编辑前先读；不修无关 bug；被拒绝的工具调用不要原样重试。
- **条件化 system-reminder**：Claude Code 用许多小片段而不写一个大而全的提示词；提示词有版本历史和 token 统计。见 [Piebald 归档](https://github.com/piebald-ai/claude-code-system-prompts)。
- **Skill 独立层**：技能目录在运行时可见；完整 Skill 正文按需加载。

另见 [腾讯云解析](https://cloud.tencent.com.cn/developer/article/2701872?policyId=1003) 与 [labuladong 指南](https://labuladong.online/zh/interview/agent/system-prompt/)。

## 3. Codex 的做法

- 基座提示词是 [base_instructions/default.md](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/prompts/base_instructions/default.md?plain=1)；身份是终端里的 coding assistant。
- 项目指令通过 `AGENTS.md` 层次发现：`AGENTS.override.md` > `AGENTS.md` > 配置的 fallback；从 Git 根目录向当前目录逐层拼接。见 [open-docs](https://github.com/bgauryy/open-docs/blob/main/docs/codex_cli/05-system-prompts.md)。
- 审批模式会影响行为：`never` / `on-failure` 下可以主动跑测试和 lint；`untrusted` / `on-request` 下，耗时的验证应等用户确认。
- Git 规则明确：不新建分支、用 Git 提交、pre-commit 失败就修、最后检查 status。
- 测试理念：先跑离改动最近的测试，再逐步扩大；没有测试的仓库不要硬加测试；不要修无关 bug。
- 主提示词可用 `experimental_instructions_file` 覆盖；review 和 compaction 提示词与主提示词分开。
- Codex 支持 `tool_search` / 延迟加载工具：静态工具列表尽量小，完整 schema 按需加载。

## 4. 《上下文工程》中的技巧

复习笔记最终收敛为十条铁律。与提示词直接相关的是：

| 技巧 | 含义 | 为什么重要 |
|---|---|---|
| 静态前缀 + 动态后缀 | system 和 tools 字节级稳定；变化数据追加到末尾 | prompt-cache 命中与稳定延迟 |
| 标准 API 消息格式 | 不要手拼 `USER: ... ASSISTANT: ...` | Chat Template 需要结构化角色 |
| Markdown + XML 结构 | Markdown 给人看层次，XML 给模型精确语义块 | 比一大段散文更利于指令遵循 |
| SOP 优于规则堆砌 | 用短流程写入口、步骤和退出条件 | 避免矛盾或孤立规则 |
| 业务规则可执行 | 明确“什么时候用什么、例外是什么” | 减少模型自由裁量带来的不稳定 |
| Skills 渐进式披露 | 小目录常驻，完整正文按需加载 | token 与注意力效率 |
| Skill description 是路由条件 | 写何时用、何时不用、反例 | 减少漏选、错选技能 |
| 状态栏放末尾 | 当前状态放在尾部 user/status 消息，由代码维护 | 利用近因注意力，且不修改 system 前缀 |
| 压缩与隔离 | 在两次调用之间压 tool results；大任务用子 Agent 隔离 | 保留决策的同时控制上下文 |
| 工具描述质量 | 写边界、示例、性能提示和协作关系 | 工具描述就是操作手册 |
| 固定 few-shot | 用稳定示例集，不要每轮动态检索示例 | 动态示例会重写前缀、破坏缓存 |

注意：笔记记录原书中部分实验百分比（如打乱组织导致 >30% 下降、详细错误信息使成功率 60%→95%）在现行实验中未复现。应把它们当作历史点估计，而不是实测事实。

## 5. 当前提示词的差距

| 差距 | 当前状态 | 后果 |
|---|---|---|
| 中英混搭 | system 英文、工具描述中文 | 前缀不一致；工具 schema 读取更难；缓存/键值语义不清 |
| 动态数据在 system | `dynamicSuffix` 包含 runtime/Python/tool 配置；轨迹里 `time_context` 出现在 system section | 可能破坏前缀缓存；与书中 §2.1 相反 |
| 知识规则常驻 | `knowledgeEnabled` 会把三段长 MCU 规则加进 system | token 成本；知识指引与 Skill 重复；产生提示词变体 |
| 缺少显式 SOP | 规则是并列段落，没有可见任务循环 | 模型可能跳过取证、规划或验证 |
| 工具描述太薄 | 很多工具只有一句中文描述 | 缺少边界、示例和失败指引 |
| 无固定 few-shot | 对高频失败行为没有稳定示例 | “先问再猜”“先读后改”“知识优先”表现不稳定 |
| 技能描述是功能介绍 | 多为“我能做什么”+自动触发词 | 漏选/错选；例如 legacy EIDE 被加载但最终用手搓 Make/GCC |
| 输出风格不完整 | 只有“用用户语言沟通” | 没有文件/行号引用格式、工具调用前不加冒号、简洁回复等规则 |

## 6. 设计结论

1. 系统提示词应是**小而稳定的策略文档**，不是知识库。
2. 知识和 MCU 专属流程应放进 `mcu-*` 与项目 `kb-*` Skill；系统提示词只保留路由句。
3. 提示词应有**简短任务 SOP**和明确的停止/提问条件；详细规则应挂在这个 SOP 下面。
4. 工具描述应承载工具专属边界与示例；系统提示词不要重复。
5. 动态状态（时间、权限变化、当前目标、环境）应追加到上下文末尾，而不是改写静态前缀。
6. 技术层内部语言应一致；用户可见输出跟随用户语言。
