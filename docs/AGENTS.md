# AGENTS.md — 文档标准

本文件定义 mcustudio-harness 人类可读文档的分类、事实归属、写作与校验规则。编辑文档前读本文件；机械检查使用 `pnpm verify:docs`。

## 文档结构

文档按职责分层。一个事实只有一个归属，其他位置通过相对链接引用。

| 层级 | 职责 | 不应放什么 |
|---|---|---|
| 根 `AGENTS.md` | 每次工作都必须知道的常驻规则、阅读入口、检查选择 | 教程、实现细节、状态台账 |
| `docs/product.md` | 唯一产品需求与验收基线：范围、行为、验收条件 | 实现细节、测试日志、历史计划 |
| `docs/engineering.md` | 工程入口与索引：架构、安全、开发、测试、子系统的导航 | 大段实现细节 |
| `docs/architecture.md` | 有序总图：进程关系、依赖方向、数据流、复用边界 | 类型定义、逐包细节、状态标注 |
| `docs/subsystems/*.md` | 每个子系统的契约、语义、限制与失败行为 | 跨子系统叙事 |
| `docs/security.md` | 跨切面安全规则：权限、审批、凭据、隔离 | 单个包的全部实现细节 |
| `docs/development.md` | 安装、启动、日常命令、CI 与仓库操作 | 需求与验收 |
| `docs/testing.md` | 检查矩阵、证据层级、E2E 授权规则 | 功能需求 |
| `docs/defensive-patterns/*.md` | 从真实缺陷提炼、评审必须执行的规则 | 事故叙事、类型定义 |
| `docs/postmortem/*.md` | 真实事故的机制、时间线与护栏 | 日常修复记录、计划 |
| `docs/superpowers/specs/*.md`、`docs/superpowers/plans/*.md` | Superpowers 的设计规格与实施计划，按 `YYYY-MM-DD-<topic>-design.md` / `YYYY-MM-DD-<feature>-plan.md` 命名 | 产品需求、工程契约、可重复操作 |
| `docs/research/*.md` | 带日期的非规范历史快照与实验证据 | 任何当前约束或规范声明 |
| `.agents/skills/*/SKILL.md` | 可重复的操作流程 | 产品或工程事实 |

`docs/superpowers/` 仅承载工作流规格与计划，不替代 `docs/product.md`、`docs/subsystems/`；`.superpowers/` 是 gitignored 的临时草稿目录，不放正式文档。

## 文档类型

每个常设文档归类为教程或参考。教程按顺序达到一个结果，只引入当前步骤需要的概念；参考定义查询范围与当前行为，不写教学顺序。两部分都较大时分开写。

## 写作规则

- 只写当前状态。历史放 Git、PR、`docs/research/` 或 `docs/postmortem/`。
- 一段一个物理行；表格、代码块和列表保持自己的格式。
- 一个事实一个家。搜索一个独特短语，只保留一处，其他位置链接。
- 不写实现状态标注（“已实现”“未来”“待补”）。用户可依赖的能力边界写进 `product.md` 的“当前可用范围 / 当前边界”，证据层级与缺口写进 `docs/testing.md`。
- 不写评审或修复台账、阶段计划、推理过程、测试走查。
- 不手抄会漂移的清单；能由源码、脚本或测试生成的，写生成方式或链接。
- 链接使用相对路径；本地链接与锚点必须可解析。
- 根 `AGENTS.md` 不超过 150 行；常设文档按 `scripts/doc-budgets.json` 的字符预算校验。中文按 Unicode 字符数统计，不按英文 word。
- `docs/research/` 是冻结历史：每个文件带历史快照横幅，不得写“继续有效”“仍适用”“以此为准”等规范性语句，不得通过引用把旧快照并入当前规范。仍适用的约束必须先迁入正式文档。

## 放置判断

- 产品行为、验收条件、未完成要求 → `docs/product.md`。
- 架构关系、进程与数据流 → `docs/architecture.md`。
- 某模块的 API、类型、状态机、限制 → `docs/subsystems/<name>.md`。
- 安全、权限、审批、凭据、隔离 → `docs/security.md` 或对应子系统页。
- 启动、构建、命令、CI → `docs/development.md`。
- 测试策略、检查矩阵、证据层级 → `docs/testing.md`。
- 真实缺陷的通用规则 → `docs/defensive-patterns/`。
- 真实事故的完整机制 → `docs/postmortem/`。
- 一次性研究、评审、实验证据 → `docs/research/YYYY-MM-DD-<slug>.md`。
- 可重复操作 → `.agents/skills/`。

## 文档门禁

`pnpm verify:docs` 检查公开清单、文件存在、相对链接与锚点、私有路径、根 `AGENTS.md` 行数、常设文档字符预算、研究快照命名与历史横幅。门禁失败时先修复来源事实或链接，不得通过删除必要契约或扩大预算绕过。
