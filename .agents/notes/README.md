# Agent Notes

Agent Note 记录影响代码库的持久决策：为什么这样做、放弃了什么、怎么验证。它不是教程、变更日志或实现清单。

## 目录与命名

```text
.agents/notes/
├── proposed/{feature,bug-fix,simplification,architecture,process,testing}/
├── implemented/{...}/
├── rejected/{...}/
└── archived/{...}/
```

- 文件名：`yyyy-mm-dd-topic-title.md`；日期是首次提议日期。
- 生命周期目录 = 状态；移动目录必须同时改 `Status:` 行。
- 类：`feature` / `bug-fix` / `simplification` / `architecture` / `process` / `testing`。

## 格式

```markdown
# Agent Note: <title>

Status: proposed | implemented | rejected — <one-line reason>

## Problem

## Proposal / Decision

## Alternatives considered

## Consequences / Acceptance criteria
```

- `## Alternatives considered` 强制；没有替代方案的决策不进入 `implemented/`。
- `implemented/` 用 `## Decision` 与 `## Consequences`，不得出现 `## Proposal` / `## Plan` / `## Acceptance criteria`。
- `archived/` 是冻结历史，不再作为当前权威。

## 何时写

- 需要记录持久决策理由、放弃的替代方案、验证条件时。
- 机械改动、局部 UI、纯实现细节不写。
- 同一决策已有 owning note 时更新它，不重复创建。
