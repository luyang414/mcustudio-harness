# GitHub automation

- 本仓库不配置 GitHub Actions 工作流；检查按[测试与检查](../docs/testing.md#测试与检查)在本地执行。
- 安装使用 `pnpm install --frozen-lockfile`，Node 版本与[开发运行](../docs/development.md#开发运行)一致。
- 默认 `permissions: contents: read`；若将来恢复自动化，新增 job 或 required checks 时同步工程手册和分支保护。
