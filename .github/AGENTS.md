# GitHub automation

- `ci.yml` 保持 `static`、`test`、`build` 三个 job；测试与构建覆盖 Ubuntu / Windows。
- 安装使用 `pnpm install --frozen-lockfile`，Node 版本与[工程手册](../docs/engineering.md#开发运行)一致。
- 修改 job 或 required checks 时同步工程手册和分支保护；默认 `permissions: contents: read`。
- 检查职责见[测试与检查](../docs/engineering.md#测试与检查)。
