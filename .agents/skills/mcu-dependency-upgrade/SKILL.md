---
name: mcu-dependency-upgrade
description: "Use when the user asks to upgrade, bump, check the latest version, or assess how far behind a dependency is in mcustudio-harness — especially Electron, electron-builder, @earendil-works/pi-*, the DSH vendor, TypeScript, Vite, Vitest, pnpm, or any package in package.json/pnpm-lock.yaml. Also use when an upgrade needs a breaking-change impact scan and a validation plan. 适用于升级 Electron、Pi SDK、DSH 或其他依赖，查最新版本、评估落后多少，并完成校验、测试与打包。"
---

# 依赖升级

先分清请求：用户只问“最新多少 / 落后多少”时，只做盘点和上游核对，不改文件；用户说“升级”时，继续改 pin、安装、验证；用户没有明确升级但问题指向安全或兼容性时，先给方案和影响面，再执行。

## 1. 固定当前版本

1. 读取 `git status --short --branch`，保护未提交工作；升级不要混进无关改动。
2. 找出所有 pin 位置，而不是只看根 `package.json`：
   - 根 devDependency、工作区包的 dependency、`apps/desktop/package.json`、`packages/runtime-pi/package.json`。
   - `pnpm-lock.yaml` 中该包的解析项，以及 `pnpm why <pkg> --depth 3` 的实际安装版本。
   - `engines`、`.nvmrc` 和 Electron/Node 的运行时要求。
3. 记录“声明版本、锁定版本、实际安装版本”三者；不一致时分别写出。
4. 家族包必须整体移动：`@earendil-works/pi-*` 的 `pi-ai`、`pi-mcp`、`pi-tui`、`pi-codemode`、`pi-agent-core` 等由 `pi-coding-agent` 带入，升级后确认 `pnpm why` 只有一个版本。
5. DSH 不是 npm semver 包：核对 `vendor/dsh-frontend/manifest.json` 的固定提交、本地源码和[来源台账](../../../vendor-provenance.md)。Electron 相关联动检查 `electron`、`electron-builder`、`@electron/asar`、`@electron/rebuild`、`app-builder-lib`，以及 `node-pty`、`koffi` 的原生模块。

## 2. 查上游与差距

按目标包选择命令，输出保留原始 JSON 或关键行：

```text
pnpm view <pkg> version dist-tags --json
pnpm view <pkg> versions time --json
pnpm outdated -r
pnpm why <pkg> --depth 3
```

- 用 `versions` 和 `time` 计算落后几个 patch/minor/major，以及每个版本的发布日期。
- 读取从当前版本到目标版本的完整 changelog 或 release notes，不只读最新一节。Pi 的 npm tarball 带 `CHANGELOG.md`；Electron 查官方 releases 和 breaking changes；DSH 查固定提交与来源台账。
- 标出安全修复、Node/Electron 最低版本、原生模块 ABI、默认模型/ provider 目录、配置或 API 改名。
- 版本相关接口、hook、flag、导出或文档冲突，按[source-driven-development](../source-driven-development/SKILL.md)核对目标版本的公开类型、实现和实际入口。

## 3. 影响面扫描

1. 用 `rg` 找实际调用点，不靠猜。列出“直接命中 / 间接依赖 / 无影响”。
2. Pi 只允许 `packages/runtime-pi` 接 SDK；重点查 `SessionManager.open` 的 sessionDir、`getShellConfig` 的 Windows transport、`SettingsManager` 的设置 API、扩展 `render()` 返回值、prompt/steer 时序和事件类型。
3. Electron 查 `apps/desktop` 的 `BrowserWindow`、preload、`electron-builder.config.mjs`、图标/签名、`node-pty`/`koffi` 打包和 `app.asar.unpacked`。
4. DSH 查 `vendor/dsh-frontend` 的源码、`routes.json`、来源清单和 `vendor-provenance`；不要把 vendor 当成普通 npm 依赖直接 `pnpm update`。
5. 测试失败先判断是“上游有意的行为变化”还是“我们的回归”。只有前者且有 changelog/源码证据时才调整测试；否则保留失败并报告。

## 4. 落地升级

1. 主工作区有未提交改动时，用独立 worktree/分支，例如 `chore/upgrade-<pkg>-<version>`，不要 stash 后把升级混进原工作区。
2. 更新所有 pin；仓库使用精确版本的地方保持精确版本，不盲目 `pnpm update`。
3. 执行 `pnpm install`，检查 `git diff --stat` 和 `pnpm-lock.yaml`：锁文件变化应限于目标包及其必要的传递依赖。
4. 需要适配时只改唯一适配层；不要在 `apps/desktop` 直接 import Pi SDK，也不要让领域包依赖 Pi。
5. 如果升级改变默认模型、provider 目录或配置格式，补最小回归；不要只改实现不补测试。

## 5. 验证顺序

从便宜到贵，逐项读取退出码和关键输出；已通过且未受后续改动影响的检查不重复。

| 范围 | 命令 | 何时 |
| --- | --- | --- |
| 类型与引用 | `pnpm typecheck` | 每次升级 |
| 目标包测试 | `pnpm exec vitest run packages/runtime-pi/tests` 或对应包测试 | 改到该包 |
| 全量测试 | `pnpm test` | 每次升级 |
| 构建 | `pnpm build` | 每次升级 |
| DSH 资产 | `pnpm desktop:dsh:build`、`node vendor/dsh-frontend/build.mjs --verify` | 改到 DSH/桌面资产 |
| 打包 | `pnpm desktop:pack:win` | 改到 Electron、Pi、桌面依赖 |
| 静态门禁 | `pnpm lint`、`pnpm verify:docs`、`pnpm verify:boundaries`、`pnpm verify:workspace-deps`、`pnpm verify:secrets`、`pnpm verify:vendor`、`pnpm skills:audit` | 按改动面选择 |

- 打包不再强制仓库根 `.env` 的 `MCU_ACCOUNT_API_BASE`；账号地址可选，未配置时产物不写 `resources/.env`。新 worktree 若缺 `node_modules/electron/dist`，先运行 Electron 的安装脚本再打包。
- registry 下载超时不是代码失败。可用持久 `MCU_PACK_STORE_DIR` 重试；仍失败时报告“打包被网络阻断”，不要声称通过。
- 桌面 E2E、CDP 自测和真实窗口冒烟只在用户明确要求时运行。

## 6. 报告与提交

报告至少包含：

- 当前版本、目标版本、发布日期、落后几个版本/多少天。
- 安全修复、breaking changes、直接命中的调用点和测试调整。
- 改动文件、实际执行的命令与结果、打包体积变化、仍待验证项。
- 失败项要区分本次回归、既有缺陷和网络/环境阻断。

提交前使用[mcu-pre-push-checks](../mcu-pre-push-checks/SKILL.md)，检查 `git diff --check`、密钥和构建产物。提交信息用 `chore(deps): upgrade <pkg> to <version>`，正文写验证命令与结果。没有明确指示不 push、不合并；人工负责最终批准。

## 示例

**Pi 1.5.0 → 1.8.0**：根 devDependency 和 `packages/runtime-pi` 两处 pin 同时改；`pnpm why` 确认所有 `pi-*` 都是 1.8.0；读 1.6–1.8 的 changelog，重点看 `SessionManager`、`getShellConfig`、扩展 `render()` 和 Windows 修复；因 1.8.0 目录不再把 `claude-sonnet-4-5` 标为 reasoning，测试改为从目录选一个带推理等级的 Claude 模型；全量测试、构建和打包通过后记录体积变化。

**Electron 升级**：同时核对 `electron`、`electron-builder`、`@electron/asar`、`@electron/rebuild`；检查 `node-pty`/`koffi` 原生模块和 `app.asar.unpacked`；重新打包后从 exe 提取图标和版本信息，确认 `signAndEditExecutable`、NSIS 图标和 `resources` 清单没有回退。
