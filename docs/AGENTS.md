# AGENTS.md — 文档标准

本文件定义文档分层、写作规则与「一个事实一个家」。它适用于人读文档；`.agents/notes/` 的决策记录遵守自己的格式。

## 文档分层

| 层 | 职责 | 不该放什么 |
|---|---|---|
| 根 `AGENTS.md` | 每次会话都需要的常驻规则索引，每条 1–3 行并链接 home | 教程、架构细节、决策历史 |
| `docs/architecture.md` | 当前架构地图：四层、模块职责、真源规则、事件模型、依赖方向 | 类型定义细节、逐包 API、决策历史 |
| `docs/development.md` | 环境、命令、目录、hooks、构建与打包 | 运行时设计理由、架构决策 |
| `docs/testing.md` | 测试分层、L0 契约测试、快照回放、覆盖率、负向测试 | 具体测试代码清单 |
| `docs/security.md` | 威胁模型、信任边界、Proposal、审批、沙箱、密钥、供应链 | FFI 代码细节、UI 文案 |
| `docs/glossary.md` | 项目术语表 | 教程、决策记录 |
| `docs/requirements/README.md` | 需求基线指针、公开范围、归档规则 | 当前架构解释 |
| `docs/subsystems/<package>.md` | 每包的类型、语义、公开契约、扩展点（P1） | 行为叙事、决策理由 |
| `docs/cookbook/<task>.md` | 可复现的步骤型 how-to（P1） | 设计理由（链接 note） |
| `docs/defensive-patterns/<artifact>.md` | 按工件分类的防御规则（P1） | 类型定义、决策历史 |
| `docs/postmortem/<id>.md` | 事故时间线、根因、修复、教训（P2） | 教程、决策记录 |
| `docs/user/<topic>.md` | 面向用户的产品指南（P2） | 贡献者流程、内部架构 |

## 写作规则

- 写当前状态，不写变更史；历史进 git / PR / Agent Note。
- 一段一个物理行，便于 diff 与机器检查。
- 链接优先于复述；同一事实只在一个 home 出现。
- 不写实现状态标注（「已实现」「未来会做」）；状态由代码、包清单与里程碑承载。
- 不手抄自动生成的目录、事件表、测试清单；由生成器或 gate 维护。
- 中文为主；代码标识符、命令、类型名保持英文。
- 代码块中的 TypeScript 必须能编译；不能编译的示例标注 `text`。

## 校验

- 相对链接必须可解析；`pnpm verify:docs` 只扫描 `docs/requirements/public-manifest.json` 白名单内的公开文件。
- 根 `AGENTS.md` ≤ 150 行；超出时把内容移到 `docs/` 并留链接。
- P0 不引入字数预算、双语配对、type-equiv；这些在 P2 按需加。
