# 开发指南

## 前置条件

- Node.js >= 22.19（P0 使用 22.x；Pi 最低要求 22.19；CI 可另跑 24 兼容验证）。
- pnpm 11（`corepack enable` 后可解析 `packageManager`）。
- Git 2.26+。
- Windows 推荐 PowerShell 7；WSL 可选，但 checkout、依赖与构建工具保持在同一 OS 环境。

## 首次安装

```sh
pnpm install
pnpm typecheck
```

`pnpm install` 会安装 workspace 依赖并同步 lefthook hooks。若 hooks 缺失：

```sh
node scripts/install-lefthook.mjs
```

## 常用命令

```sh
pnpm lint
pnpm typecheck
pnpm typecheck:scripts
pnpm test
pnpm build
pnpm verify:boundaries
```

- `pnpm build` 当前为 `tsc -b` + 最小入口 bundle；Electron 打包在 M0-A 后接入。
- `pnpm test` 使用 Vitest；L0 契约测试与快照测试在 P1 增加。
- `pnpm verify:boundaries` 检查依赖方向与禁止 import。

## 目录约定

- `packages/<name>`：一个包一个职责；包内 `src/`、`tests/`、`README.md`。
- `apps/desktop`：Electron main / preload / renderer。
- `apps/agent-host`：Host 进程。
- `capabilities/`：内置工具与领域包。
- `infrastructure/`：数据库 / 存储 / 安全。
- `docs/`：权威文档；`docs/AGENTS.md` 定义分层。
- `.agents/skills/`：Agent 工作流；`.agents/notes/`：决策记录。

## 环境变量与密钥

- 不提交 `.env`；需要的变量写入 `.env.example`。
- API Key 进系统凭据存储；测试与本地开发通过环境变量注入。
- 日志、事件与导出文件中的敏感值必须脱敏或哈希外置。

## Git hooks

- `pre-commit`：暂存文件 lint、密钥扫描（`pnpm verify:secrets`）、空白检查。
- `pre-push`：`pnpm typecheck`（包含 packages 与 `typecheck:scripts`）。
- 完整检查矩阵由 CI 承担；本地只跑与改动相关的最小证据（`mcu-pre-push-checks` skill 在 P0-b 落地；P0-a 阶段直接用 `pnpm` 命令）。

## CI / required checks

`.github/workflows/ci.yml` 的 required check 名称：

- `static`
- `test (ubuntu-latest)`
- `test (windows-latest)`
- `build (ubuntu-latest)`
- `build (windows-latest)`

GitHub 远端接入后，将这些名称配置为 `main` 的分支保护 required checks；改名必须同步 `.github/workflows/ci.yml`、`.github/AGENTS.md` 与本文件。

## 移植与许可

- 每次 DSH / Pi 移植：P0-a 期间先更新 `vendor-provenance.md`；P0-b 起同时更新 `vendor-provenance.json` 与 Markdown 视图。
- 记录源 commit、`worktreeDiff`、源/目标路径、修改摘要、许可、维护人、验证项。
- DSH / Pi 为 MIT；Montserrat 字体为 SIL OFL。品牌资源与 `ui-brand-official` 禁止复用。

## Windows 注意

- 路径长度、符号链接、ACL 与 PowerShell 行为可能与 Linux 不同。
- 从 Agent/IDE 宿主进程启动打包产物前，先删除继承的 `ELECTRON_RUN_AS_NODE`；否则 Electron 以纯 Node 模式运行，`require('electron')` 不可用。启动子进程时同时清空 `NODE_OPTIONS` 中的宿主注入钩子。
- 打包时若宿主对解压目录加了文件锁，用 `electronDist` 指向已安装的 `node_modules/electron/dist`，跳过重复解压。
- `CLAUDE.md` 在无法创建符号链接时使用 `@AGENTS.md` 的一行文件。
- ACL 不可用时按 S1 最小受限执行器降级，并在 UI/文档中明确标注。
