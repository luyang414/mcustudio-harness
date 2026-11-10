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
| 2026-11-10 | 初始审计 | 公开镜像与 `public-manifest.json` 建立；仓库根 `通用Agent-需求与架构-v0.7.md` 原稿、v0.1–v0.6、`深入Agent/` 书籍文件、`.workbuddy/`、`.idea/` 不进入首次提交。 |
