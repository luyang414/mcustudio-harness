# 系统提示词实施计划

> 本计划把 `../specs/2026-11-25-system-prompt-requirements.md` 的需求映射到具体文件与验证步骤。顺序上先修缓存/正确性问题，再做措辞打磨。

## 1. 当前代码地图

| 关注点 | 当前位置 | 说明 |
|---|---|---|
| 系统提示词文本 | `apps/agent-host/src/coding-system-prompt.ts` | `buildCodingSystemPrompt(mode, planMode, subagents, knowledgeEnabled)` |
| 提示词装配 | `apps/agent-host/src/coding-service.ts` | `openHostSession` 接收 `systemPrompt`、`dynamicSuffix`、`contextSuffix` |
| 工具描述 | `packages/agent-host/src/coding-tools.ts` | 多为中文单句描述 |
| 上下文 section | `apps/agent-host/src/coding-messages.ts` | 把 `project_context`、`runtime_context`、`skills`、`time_context` 投影为上下文注入 |
| Pi 提示词合成 | `packages/runtime-pi/src/session.ts` | 无资源时用 `appendSystemPrompt` 拼接 `dynamicSuffix` |
| 提示词测试 | `apps/agent-host/tests/coding-system-prompt.test.ts` | 当前覆盖有限 |

## 2. 阶段 0 — 基线测量

改动前：

1. 采集每个 mode/knowledge/subagent 组合的当前提示词。
2. 记录：
   - 各段 token（system、tools、context）；
   - 首 token 延迟；
   - 若 provider 暴露，记录 prompt-cache 命中率；
   - 一组代表性任务的评估结果。
3. 基线存放在评估输出目录，不写进文档；使用评估工具。

代表任务：

- 简单读取/解释。
- 单文件修改 + 测试。
- 多文件修改 + 失败测试。
- 缺信息、需要提一个问题。
- MCU 知识问题，应使用 `kb-*` 技能。
- 编译/烧录/调试，应使用 `workflow`/embeddedskills。
- 权限模式行为：只读 / workspace-write / danger-full-access。

## 3. 阶段 1 — P0 改动

### 3.1 `coding-system-prompt.ts`

目标结构：

```text
<role>
  身份与范围
</role>

<task_loop>
  理解/取证 -> 计划 -> 编辑 -> 验证 -> 报告
</task_loop>

<tool_policy>
  专用工具、证据处理、权限说明
</tool_policy>

<knowledge_policy>
  一句路由：kb-* / mcu-peripheral-config -> mcu_knowledge
</knowledge_policy>

<output_policy>
  用户语言、简洁、file_path:line_number、阻塞项
</output_policy>
```

改动：

- 抽出 `buildStaticSystemPrompt()`，返回稳定的策略文本。
- 单独保留 `buildDynamicSuffix()`，承载模式/权限/知识/工具环境说明。
- 删除 `coding-system-prompt.ts` 中三段长 MCU 段落；移入 `mcu-peripheral-config` 和项目 `kb-*` Skill。
- 增加任务 SOP 与停止/提问条件。
- 增加输出语言规则：用用户语言回复；代码/路径/命令/报错原样保留。
- 增加输出风格：结论先行；`file_path:line_number`；工具调用前不旁白。

### 3.2 `coding-tools.ts`

- 用英文（或选定的技术语言）重写高风险工具描述：
  - `exec_command`：单 executable+args；cwd；timeout；后台；读取 output。
  - `edit_file`：先读；唯一 oldText；保护并发修改。
  - `write_file`：创建 vs 覆盖。
  - `read_file`/`search_files`/`find_files`：范围、上限、失败语义。
  - `todo_write`/`todo_read`：仅实施阶段使用。
- 工具描述能承载的规则从 system prompt 删除。
- 在能防止误用的参数处补短示例。

### 3.3 `coding-service.ts` / `session.ts` / `coding-messages.ts`

- 核对 `dynamicSuffix` 与 `time_context` 是否进入静态前缀。
- 如果是，移动到末尾 `user`/status 上下文消息。
- `runtime_context` 中平台/工作区/模型若会话内稳定，可留；否则移到末尾。
- 保证 `contextSuffix`（当前目标/计划）追加在静态前缀之后。

### 3.4 测试

在 `apps/agent-host/tests/coding-system-prompt.test.ts` 增加：

- `mode` × `knowledgeEnabled` × `subagents` 组合快照。
- 相同输入重复构建字节一致。
- 知识关闭时提示词不含 `mcu_knowledge`/`kb-*` 句子。
- 知识开启时只有一句路由，不包含完整流程。
- 工具描述与 system prompt 使用同一技术语言（正则或夹具检查）。

## 4. 阶段 2 — P1 质量

### 4.1 技能描述

文件：`apps/agent-host/resources/embeddedskills/*/SKILL.md`、`apps/agent-host/resources/knowledge-skills/*/SKILL.md`、项目 `.agent/kb-*`。

模式：

```text
description: 何时使用…… 何时不使用…… 改用……
```

补真实失败反例：

- `eide`：旧 `.eide/eide.json` 或无 `eide.yml` → 用 `makefile` 或 `gcc`；不要手搓 `make`。
- `workflow`：只编译 → `references/session-build.md`；多阶段 → `references/execute.md`。

### 4.2 固定 few-shot

只在评估显示具体失败时加。2-3 个示例放静态提示词或 Skill，绝不动态检索。

### 4.3 状态栏

增加代码生成的末尾状态消息：

```text
<agent_status>
  goal: ...
  changed_files: ...
  checks: ...
  unresolved: ...
  todo: ...
</agent_status>
```

规则：

- 代码生成，不是模型统计；
- 追加在末尾；
- 替换或按时间明确排序；
- 涉及未计算维度时，不能替代原始证据。

### 4.4 prompt-cache 不变量

- 记录每个支持变体的静态前缀哈希。
- 断言会话内只有动态后缀变化。
- 若 provider 暴露，评估工具记录 cache 命中率。

## 5. 阶段 3 — P2 加固

| 项 | 动作 |
|---|---|
| 评估基线 | 增加提示词评估用例与小型 runner，对比旧/新提示词。 |
| 提示词版本化 | 在提示词代码旁或评估记录中维护简短 changelog；每次改动记录理由与 diff 摘要。 |
| 提示注入夹具 | 保留/扩展 `<untrusted-data>` 标记测试；技能文档不能自我授权。 |
| Token 预算 | 按 section 跟踪 system prompt token；设软预算并审查回退。 |
| 语言 A/B | 对目标模型比较英文技术层 vs 中文技术层的工具调用正确率与缓存指标。 |

## 6. 验收指标

| 指标 | 要求 |
|---|---|
| 代表任务工具调用正确率 | 有基线；不回归；高风险工具有提升 |
| 任务成功率 | 有基线；不回归 |
| 知识/技能路由准确率 | 有基线；MCU 任务可测量提升 |
| Prompt tokens（system + tools） | 有基线；删除重复规则后下降；无理由不得增加 |
| 首 token 延迟 | 有基线；不回归；理想情况因缓存改善 |
| prompt-cache 命中率 | 有基线则提升或保持 |
| 协议/schema 遵循 | 现有测试通过 |

## 7. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 动态数据移末尾影响模型注意力 | A/B 测试；保留状态栏；验证任务成功率与延迟 |
| 提示词重写导致工具调用回退 | 快照测试 + 评估集；必要时用开关灰度 |
| 技能描述太长 | 描述保持简短；细节放 Skill 正文/reference |
| 英文技术层影响中文体验 | 输出规则强制中文回答；单独评估回答质量 |
| 条件变体太多 | 限制变体数；把二值会话条件移到动态后缀 |

## 8. 完成定义

- 所有 P0 需求实现并有测试覆盖。
- P1 项在评估证据后合并。
- `pnpm typecheck`、`pnpm lint`、`pnpm test` 通过；相关提示词测试通过。
- 不新增全局“必须使用技能”规则。
- 提示词变更记录包含文件、测试、指标和剩余风险。
