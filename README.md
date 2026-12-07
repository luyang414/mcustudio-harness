# McuStudio Harness

单 Agent 通用 Coding 桌面，采用 Electron、DSH React 前端与独立 Pi Host，当前处于 pre-alpha。

- [产品与验收](docs/product.md)：当前需求、实际可用范围与第一版验收。
- [工程手册](docs/engineering.md)：架构、安全、运行、测试与维护。
- [文档标准](docs/AGENTS.md)：文档分层、事实归属与校验规则。

使用 Node.js 24.23.0、pnpm 12.26.0，执行 `pnpm install --frozen-lockfile`，用 `pnpm desktop:dsh:host` 启动桌面。真实模型验收使用 OpenCode Go 的 `deepseek-v4.1-flash`（`high` 推理）；凭据从 `~/.pi/agent/auth.json` 的 `opencode-go` 项运行时读取，不打印、不写盘。命令见[开发运行](docs/development.md#开发运行)与[测试与检查](docs/testing.md#测试与检查)。

默认 DSH 入口支持工作区、文件引用和附件、真实编辑与 Diff、命令确认与输出，以及独立用户终端。Windows 安装包构建和验证见[开发运行](docs/development.md#开发运行)。贡献见 [CONTRIBUTING.md](CONTRIBUTING.md)，漏洞报告见 [SECURITY.md](SECURITY.md)。

相关仓库登记见根目录 [repositories.json](repositories.json)：开发定位用，登记各仓库的 `id/name/role/status/path/url`，只含导航元数据，不含需求或设计正文。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。移植的 DSH 前端、字体与第三方 Skill 等组件的来源与各自许可见 [vendor-provenance.md](vendor-provenance.md) 和 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
