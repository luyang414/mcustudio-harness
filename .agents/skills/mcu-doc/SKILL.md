---
name: mcu-doc
description: Use when editing documentation or documentation entry points in mcustudio-harness.
---

# Documentation

1. 先读[文档标准](../../../docs/AGENTS.md)。需求与验收写 `docs/product.md`；工程事实按文档标准的归属分层维护，`docs/engineering.md` 是工程入口/索引；根 README / AGENTS 只做索引，技能只写可复用操作。
2. 一个事实一个家，当前事实直接更新；只有带日期的非规范研究/评审快照放 `docs/research/`，不新增修订、阶段计划或逐包重复文档。
3. 同步 `docs/public-manifest.json`；公开清单禁止私有路径。链接必须可解析，根 AGENTS ≤150 行。
4. 执行 `pnpm verify:docs`，记录实际命令与结果；涉及门禁同时跑负向控制。
