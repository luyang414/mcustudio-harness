# Agent Desktop

单 Agent 通用 Coding 桌面，采用 Electron、DSH React 前端与独立 Pi Host，当前处于 pre-alpha。

- [产品与验收](docs/product.md)：当前需求、实际可用范围与第一版验收。
- [工程手册](docs/engineering.md)：架构、安全、运行、测试与维护。
- [文档标准](docs/AGENTS.md)：文档分层、事实归属与校验规则。

使用 Node.js 24 LTS、pnpm 11.1.3，执行 `pnpm install --frozen-lockfile`。设置当前进程的 `COMMAND_GO_API_KEY` 后运行 `pnpm desktop:dsh:command-go`，使用 `deepseek/deepseek-v4.1-flash`。

默认 DSH 入口支持工作区、文件引用和附件、真实编辑与 Diff、命令确认与输出，以及独立用户终端。Windows 安装包构建和验证见[开发运行](docs/development.md#开发运行)。贡献见 [CONTRIBUTING.md](CONTRIBUTING.md)，漏洞报告见 [SECURITY.md](SECURITY.md)，来源与许可见 [vendor-provenance.md](vendor-provenance.md) 和 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
