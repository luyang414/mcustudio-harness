# McuStudio Harness

单 Agent 通用 Coding 桌面，采用 Electron、DSH React 前端与独立 Pi Host，当前处于 pre-alpha。

## 快速开始

需要 Node.js 24.23.0 与 pnpm 12.26.0。首次启动若没有可用模型，在「设置 → 提供方」配置模型提供方和 API Key。

```powershell
pnpm install --frozen-lockfile
pnpm desktop:dsh:host
```

Windows 安装包构建和开发模式见[开发运行](docs/development.md#开发运行)。

## 文档

- [产品与验收](docs/product.md)：当前需求、可用范围与验收边界
- [工程手册](docs/engineering.md)：架构、安全、开发、测试与维护
- [文档标准](docs/AGENTS.md)：文档分层、事实归属与校验规则

## 开发与验证

常用命令：

```powershell
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

桌面端到端测试、真实模型验收和硬件相关测试仅在用户明确要求时运行，详见[测试与检查](docs/testing.md#测试与检查)。

## 贡献与安全

贡献流程见 [CONTRIBUTING.md](CONTRIBUTING.md)，漏洞报告见 [SECURITY.md](SECURITY.md)。

## 许可证

本项目采用 [MIT 许可证](LICENSE)。移植的 DSH 前端、字体与第三方 Skill 等组件的来源与各自许可见 [vendor-provenance.md](vendor-provenance.md) 和 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
