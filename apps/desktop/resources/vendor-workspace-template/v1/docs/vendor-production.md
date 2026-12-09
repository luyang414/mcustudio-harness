# 厂商制作指南

厂商仓可以在 MCU Studio、Codex 或 Claude Code 中打开。根目录 [AGENTS.md](../AGENTS.md) 登记协作规则，[厂商制作 Skill](../.agents/skills/produce-mcu-knowledge/SKILL.md) 指导首轮系列基础包、外设专项与固件工程模板。厂商可以随仓维护这些工作流。

在仓根运行 `pnpm example:verify`。这条命令展示从登记、解析、候选查询到打包和工程静态验证的连接。运行回执里的 Viewer 链接配合 `pnpm review:serve` 使用。真实系列和正式归档以本厂商的手册、SDK 及脚本为依据。

## 系列知识包

以 `templates/series/` 为起点，在 `knowledge/mcu/<vendor>/<series>/` 登记 `module.json`、`sources.json` 和相应任务。脚本通过 `--sources-root` 读取 `inputs/raw/` 或用户指定的原件目录。SDK 登记带版本的解压目录及实际使用的相对文件，按示例 `sources.json` 记录 `files[]` 与 `sha256-tree` 摘要。

先完成[系列基础包](../.agents/skills/produce-mcu-knowledge/references/series-foundation.md)，再用[外设专项 Skill](../.agents/skills/produce-mcu-peripheral/SKILL.md)补外设模式、参数和中间件。合成示例先产出两料号、两封装的基础包，再演示单任务的参数格式，工程静态验证从基础包读取 SDK 和 profile。请先阅读示例的系列解析与构建入口，再按真实资料实现仓内脚本。

交付物是可安装的知识包归档。用归档实际验证清单、Skill 入口、引用和查询，保留候选及复核批次的指纹。

## 固件工程模板

从 `vendors/<vendor>/project-generate/` 开始。系列知识包提供 SDK 和 `references/knowledge/project/profiles/<SERIES>.json`，工程模板提供生成器、Core 和 IDE 布局。用匹配的知识包验证工程生成和实际工具链。模板以 `template-manifest/1` 单独交付，声明 `supports[]`、模板 Skill、生成器入口、文件摘要与内容指纹。可运行的生成器参考与来源见 `examples/minimal-series/reference/`。

## 打包与发布

先运行 `pnpm knowledge:build --series <domain/vendor/series>`，再用：

```powershell
pnpm knowledge:build -- --series <domain/vendor/series>
pnpm assets:pack -- --series <domain/vendor/series>
pnpm assets:publish --dry-run --release-base-url <HTTPS 发布根地址> --artifacts build/release/<vendor>-studio-assets
```

首次发布使用基础版本，不运行 `assets:rev`；之后同一基础版本内容更新运行 `pnpm assets:rev -- --series <domain/vendor/series>`，模板版本更新运行 `pnpm assets:rev:template`。`pnpm assets:publish --platform github|gitcode|gitee --repository <owner/repo>` 会把归档上传到平台 Release，并合并仓库根 `vendor-catalog.json`。
