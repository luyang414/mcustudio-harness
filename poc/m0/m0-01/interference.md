# 默认行为干扰项与规避方式（M0-1）

实测对象：`createAgentSession` 默认 systemPrompt（未 override）vs 本项目中性 prompt（174 字符）。
证据：`evidence/baseline-system.txt`（1894 字符）、`evidence/scenarios.json`。

| # | 干扰项 | 实测表现 | 负面影响 | 规避方式（已验证） |
|---|---|---|---|---|
| 1 | 默认 preamble 自称 "coding assistant"，并声明 "inspect files, run commands, and modify code" | `baseline-system.txt` 首段命中 `coding assistant` | 非编码任务被拉回改代码/跑命令的默认行为 | 按 profile 覆盖 `systemPrompt`（research/document/coding 各一份），断言不再含该串 |
| 2 | 默认注入 Pi 文档目录（本地 `node_modules` 绝对路径 + README/docs/examples 链接） | 默认 prompt 1894 字符，其中 docs 段占大头 | 前缀体量放大、跨机器路径漂移破坏缓存 | 覆盖 prompt 时不带 docs 段；`noExtensions/noSkills/noContextFiles` 关闭磁盘资源发现 |
| 3 | 默认工具集含 `write` / `edit` / `bash` | 未设白名单时 schema 直接暴露写与执行能力 | 研究/文档场景可越权改盘 | `tools` 只列场景所需自定义工具 + 只读内置（`read/grep/find/ls`）；`noTools:'builtin'` 或显式白名单 |
| 4 | 默认提示词用英文、面向代码仓库 | 中文任务仍可完成，但语气/结构偏代码评审 | 文档类输出格式不稳定 | 中性 prompt 明确"用提供的工具，然后停止，简短回复" |
| 5 | 工具描述缺失会降低选择率 | 自定义工具不写 `promptSnippet` 时模型倾向不调用 | 多轮空转、token 浪费 | 每个自定义工具补 `promptSnippet` + 精确 description |

## 三场景结论

| 场景 | 工具集 | 模型调用次数 | 产物校验（重新读盘，不看模型自述） |
|---|---|---|---|
| research | `kb_search` + `artifact_write` | 3 | `findings.md` 含 `HSE`、`BOOT0` |
| document | `doc_outline` + `doc_section` + `artifact_write` | 6 | `doc.md` 含标题且长度 > 40 |
| coding | `repo_read` + `repo_patch` | 9 | `src/main.c` 已变为 `delay_ms(100)` 且无旧调用 |

- 三场景均**未修改 Pi 源码**，也不需要 patch `_applyToolLoadout`。
- `modelCalls` 为本次真实请求数，含工具往返；不同模型/温度会波动。
