# Agent Desktop

[English](README.md) | 中文

Agent Desktop 是通用 Agent 桌面应用（工作标题），基于 Pi SDK 与自研 Electron + Vue 外壳；MCU 开发作为 Domain Pack 挂在通用平台之上。

> 状态：pre-alpha。API、包名与暂用产品名在首次发布前可能变化。

## 快速开始

环境：Node.js >= 22.19、pnpm 11、Git。

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

## 文档

- [文档索引](docs/README.md)
- [架构](docs/architecture.md)
- [开发](docs/development.md)
- [测试](docs/testing.md)
- [安全](docs/security.md)
- [Agent 指令](AGENTS.md)

## 贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)。本项目采用 DCO sign-off；大改动先开 Issue。

## 安全

见 [SECURITY.md](SECURITY.md)。漏洞不要发在公开 Issue。

## 许可证

[MIT](LICENSE)。第三方声明在依赖被 vendor 或打包后维护于 `THIRD_PARTY_NOTICES.md`。
