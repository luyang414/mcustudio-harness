---
name: mcu-doc
description: Use when adding or editing docs, README, JSDoc, comments, or Agent Notes in mcustudio-harness — decides the correct documentation tier and checks links and budgets.
---

# MCU Documentation

## 何时使用

新增/修改 `docs/`、README、JSDoc、注释、Agent Notes 时使用。

## 输入

- 要记录的事实与它的读者
- `docs/AGENTS.md` 的分层表
- `docs/requirements/public-manifest.json`（公开范围）

## 步骤

1. 先判断「这个事实的家」：根 AGENTS / docs / skill / note / package README / JSDoc。
2. 一个事实只写一处；其他地方只链接。
3. 写当前状态，不写变更史、不写实现状态标注。
4. 一段一个物理行；相对链接必须可解析。
5. 公开文档必须出现在 `public-manifest.json`；private 文档不得加入白名单。
6. 修改根 `AGENTS.md` 后检查 ≤150 行。

## 检查清单

- [ ] 文档层级正确
- [ ] 没有重复规则
- [ ] 相对链接可解析
- [ ] `AGENTS.md` 行数 ≤150
- [ ] 公开/private 边界正确

## 输出 / 证据

文档改动 + `pnpm verify:docs`（P0-b 起）结果。

## 参考

- `docs/AGENTS.md`
- `docs/requirements/README.md`
