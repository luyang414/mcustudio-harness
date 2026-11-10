# 需求基线索引

Current-Baseline: docs/requirements/public/current-baseline.md
Public-Manifest: docs/requirements/public-manifest.json
Last-Updated: 2026-11-10

## 当前基线

本文件是需求基线的唯一稳定入口。其他文档与 `AGENTS.md` 只链接本文件，不硬编码版本文件名。

- 当前公开基线：`docs/requirements/public/current-baseline.md`（由批准版 `docs/requirements/archive/通用Agent-需求与架构-v0.7.md` 生成；原稿为 private 归档，不进入公开仓库）。
- 公开文件白名单：`docs/requirements/public-manifest.json`；`verify:docs` 只扫描白名单内的文件。
- 历史版本：v0.1–v0.7 原稿存放在 `docs/requirements/archive/`（private、gitignored），不进入公开仓库。

## 公开范围

公开集合按设计稿 D11：当前公开基线 + 经 P0-0 逐篇判定为项目自有原创的项目文档 + 工程规范。

- 默认 private：`docs/requirements/archive/` 下的 v0.1–v0.7 需求稿原稿、`深入Agent/` 下的 PDF/EPUB 与默认 private 的精读笔记、`.workbuddy/`、`.idea/`。
- `深入Agent/*.md` 精读笔记逐篇判定，不得按目录整体放行；含大段原文复述的笔记保持 private。
- 对当前基线中引用但判定为 private 的资料，公开镜像中以「内部资料，见私有归档」说明替代，不保留死链。

## P0-0 审计记录

| 日期 | 结论 | 说明 |
|---|---|---|
| 2026-11-10 | 初始审计 | `public-manifest.json` 建立；`docs/requirements/archive/` 原稿、`深入Agent/` 书籍文件、`.workbuddy/`、`.idea/` 不进入首次提交；公开镜像已脱敏 private 路径与精读笔记引用。 |

### 分类清单（2026-11-10）

| 类别 | 文件 / 目录 |
|---|---|
| public | `README.md`、`README.zh.md`、`LICENSE`、`CONTRIBUTING.md`、`CODE_OF_CONDUCT.md`、`SECURITY.md`、`SUPPORT.md`、`GOVERNANCE.md`、`CHANGELOG.md`、`AGENTS.md`、`CLAUDE.md`、`docs/**`（含 `docs/requirements/README.md`、`docs/requirements/public/**`、`docs/plans/**`）、`基础开发规范设计稿-v0.1.md`、`评审记录-v0.3.md`、`评审记录-v0.5-v0.6.md`、`需求与架构-通用MCU开发Agent-评审稿.md`、`Agent运行时选型调研-DSH-Pi-DeepAgents-自研.md`、`芯片知识库契约草稿-v0.1.md`、`vendor-provenance.md`、`vendor-provenance.json` |
| private | `docs/requirements/archive/**`；`深入Agent/` 下全部 PDF/EPUB；以下 11 篇 `.md` 默认 private（逐篇复核前不公开）：`00-工业级Agent工程实战总结.md`、`02-上下文工程-复习精读.md`、`03-用户记忆和知识库-复习精读.md`、`04-工具-复习精读.md`、`05-Coding-Agent与通用Agent-复习精读.md`、`06-交互-观察与动作空间的扩展-复习精读.md`、`07-Agent的评估-复习精读.md`、`08-模型后训练-复习精读.md`、`09-Agent的持续进化-复习精读.md`、`10-多Agent协作-复习精读.md`、`AI-Agent进阶-全书精读与工程实战.md`；`.workbuddy/**`、`.idea/**` |
| delete | 无 |
