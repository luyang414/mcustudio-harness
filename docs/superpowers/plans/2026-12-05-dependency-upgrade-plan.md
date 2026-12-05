# 依赖升级计划

> 目标：把直接依赖、工具链、Electron、Pi 和 DSH vendor 升到 **2026-12-05 的最新稳定版本**。软件未上线，不保留旧版本兼容；可以删除废弃 shim、更新测试和快照。按交付物和安全范围验收，按批次独立提交，避免一次大爆炸后无法定位失败。

## 执行基线

- 每批从**上一批通过验收的提交**创建分支，不并行从同一个旧 `main` 开多个 worktree；上一批合并后再开始下一批。
- 开始每批前记录 `git status --short --branch` 和 `git rev-parse HEAD`，保护未提交工作。分支命名 `chore/upgrade-<topic>`。
- 每批只重写本批的 `pnpm-lock.yaml`；若锁文件冲突，从上一批验收提交重新解析，不手工拼接大段锁文件。
- `.nvmrc` 和 CI 使用精确版本 **Node 24.23.0**；pnpm 使用 **12.26.0**。开发机和 CI 独立安装 Node，桌面运行时使用 Electron 45.6.1 内置的同一 Node 版本。
- 版本清单以执行时的 `pnpm outdated -r --format json`、`pnpm outdated -r -P --format json` 和 `pnpm audit --json` 为准；下表是 2026-12-05 的快照。
- 操作流程使用[依赖升级 skill](../../../.agents/skills/mcu-dependency-upgrade/SKILL.md)；验证范围按[检查矩阵](../../testing.md#测试与检查)选择。
- 桌面 E2E、CDP 和真实窗口冒烟只在用户明确要求时运行，不因普通依赖升级自动触发。

## 安全验收范围

完整 `pnpm audit` 的 `devDependencies` 并不等于“不会交付”：Electron 会进入安装包，DSH 的 DOMPurify/KaTeX/uuid 等会进入 `dsh-desktop` 浏览器资产，electron-builder/cross-spawn/tar 属于构建工具链。验收必须按四组分别记录，不能只看 `pnpm audit --prod`。2026-12-05 快照为 53 条（1 critical、29 high、14 moderate、9 low），执行时重新计数。

| 范围 | 包含什么 | 证据 | 门禁 |
|---|---|---|---|
| Host 生产依赖 | `apps/agent-host`、`packages/*` 的生产依赖 | `pnpm audit --prod`，按 `packages__runtime-pi` 等路径过滤 | critical/high 为 0 |
| Electron 运行时 | `apps/desktop`、`electron`、`node-pty`、`koffi` | 完整审计中 `.>electron`、`apps__desktop` 路径；从 `app.asar` 读取实际版本；原生模块实际加载 | critical/high 为 0 |
| DSH 浏览器交付物 | `vendor/dsh-frontend` 进入 `dsh-desktop` 的浏览器依赖 | 完整审计中 `vendor__dsh-frontend` 路径；构建产物版本核对 | critical/high 为 0 |
| 构建工具链 | electron-builder、`@electron/asar`、cross-spawn、tar、glob、minimatch | 完整审计中 `electron-builder`/`app-builder-lib`/`@electron` 路径；`pnpm why` 和锁文件路径 | critical 为 0；high 必须修复或有可达性证据和负责批次 |

当前已确认、必须映射到批次关闭的项：

| advisory | 模块 | 当前 | 目标 | 关闭批次 |
|---|---|---|---|---|
| 1243071 high | `electron` | 44.7.0 | 45.6.1 | 第 5 批 |
| 1251537 high | `dompurify` | 3.4.16 | 3.5.1 | 第 2 批；第 6 批复核 |
| 1250823 critical | `cross-spawn` | 7.0.6 | >=7.1.2 | 第 1 批 |
| 1116232 / 1116235 / 1242659 high | `vite` | 7.1.3 | 8.4.1 | 第 3 批 |
| 1243066 high | `zod` | 4.4.3 | 4.6.7 | 第 2 批 |
| 1251030 high | `ws` | 8.22.2 | 8.23.1 | 第 2 批 |
| 1251098 moderate / 1246029 low | `fast-xml-parser` | 5.11.1 | 5.12.1 | 第 2 批 |
| 1251593 low | `minimatch` | 11.0.9 | 11.0.10 | 第 2 批 |
| tar / glob / minimatch 工具链 | electron-builder 依赖树 | 当前版本 | electron-builder 26.18 + `@electron/asar` 4.3.4 后的解析版本 | 第 5 批 |

完整审计还有 DSH 的 uuid、KaTeX、DOMPurify 其他条目，以及 Vite/工具链的多个 moderate/low；第 0 批按上述四组输出完整清单，不能只保留 `--prod` 结果。

## 目标版本

### 运行时与工具链

| 项 | 当前 | 目标 |
|---|---|---|
| Node（开发/CI/Electron 运行时） | 24.22.1（CI 24，`.nvmrc` 仍为 22） | **24.23.0**（开发/CI 独立安装；Electron 45.6.1 内置同一版本） |
| pnpm | 11.1.3 | **12.26.0** |
| TypeScript | 6.0.3 | **7.0.2** |
| tsdown（DSH 构建链） | 0.22.2 | **0.23.8** |
| Vite | 7.1.3 | **8.4.1** |
| Vitest / coverage | 4.1.12 / 4.1.12 | **5.1.2 / 5.1.2** |
| oxlint | 1.92.0 | **1.96.0** |
| dependency-cruiser | 18.7.2 | **18.9.0** |
| Playwright | 1.65.0 | **1.65.2** |
| lefthook | 2.2.2 | **2.3.1** |
| secretlint | 13.1.0 | **14.1.0**；移除已废弃的 `@secretlint/secretlint-rule-preset-recommend` |
| `@types/node` | 24.19.2 | **24.x**（保持 24 系列；当前 24.19.2 或最新 24.x，不升 26） |

TypeScript 7 是 native compiler；`import ts from 'typescript'` 只暴露版本号。仓库保留一个 dev-only `typescript6` alias（`npm:typescript@6.0.3`）给依赖检查脚本、compiler-API 测试和 DSH `branding.mjs`/`knowledge-panel.mjs`；dependency-cruiser 18.9.0 通过 `packageExtensions` 使用 TS 6.0.3。产品 `tsc` 和类型检查使用 TS 7.0.2，后续迁移到 Babel/esbuild 后移除 alias。

### 生产依赖

| 项 | 当前 | 目标 |
|---|---|---|
| `yaml` | 2.9.0 | **2.9.1** |
| `fast-xml-parser` | 5.11.1 | **5.12.1** |
| `koffi` | 3.1.1 | **3.4.0** |
| `diff` | 8.0.4 | **9.0.0** |
| `react` / `react-dom` | 18.3.1 | **保持 18.3.1**；DSH RC5 仍使用 React 18，React 19 推迟到 0.2.3+ |
| `@types/react` / `@types/react-dom` | 18.3.31 / 18.3.7 | **保持 18.3.31 / 18.3.7**，随 React 19 批次再升 |
| `zod`（Pi / DSH 传递） | 4.4.3 | **4.6.7** |
| `ws`（Pi 传递） | 8.22.2 | **8.23.1** |
| `minimatch`（Pi 传递） | 11.0.9 | **11.0.10** |
| Pi | 1.8.0 | **1.8.0**（已是 latest，执行时再核对） |

### 桌面与打包

| 项 | 当前 | 目标 |
|---|---|---|
| Electron | 44.7.0 | **45.6.1**，内置 Node 24.23.0（[发行记录](https://releases.electronjs.org/releases.json)） |
| electron-builder | 26.17.0 | **26.18.0** |
| `@electron/asar` | 3.4.1 | **4.3.4** |
| cross-spawn | 7.0.6 | **>=7.1.2**；8.0.0 仅在工具链 peer 验证通过后采用 |
| tar / glob / minimatch（构建工具链） | electron-builder 当前解析 | 随 electron-builder/asar 升级；不足时用 `pnpm-workspace.yaml` 顶层 `overrides` 补丁 |
| `node-pty` | 1.2.0-beta.15 | **1.2.0-beta.19**；stable 1.1.0 早于当前 beta 线，会回退 ConPTY 1.25.260303002 |

### DSH vendor

当前 `vendor/dsh-frontend/manifest.json` 固定提交为 `9c2670d3bce5275e0d1610272958121af87787bb`（DSH `0.2.2-rc.5`）。DSH 不是 npm semver 包，不能逐个升级 `vendor/dsh-frontend` 的 devDependencies；本轮已整体更新源码、manifest、哈希和[来源台账](../../../vendor-provenance.md)。DSH 交付物至少复核：`dompurify >=3.5.0`、`katex >=0.18.2`、`uuid >=11.1.1`、`fast-xml-parser >=5.12.1`、`zod >=4.6.6`。RC5 仍使用 React 18，按评审本轮保持 React 18.3.1；React 19 推迟到 DSH 0.2.3+ 迁移。

## 全局约束

- Pi SDK 只允许 `packages/runtime-pi` 接入；Electron 只允许桌面 Main/preload 接入；领域包不依赖 Pi 或 Electron。
- DSH 通过本地源码、`routes.json` 和来源台账维护，不把 vendor 当普通 npm 依赖直接 `pnpm update`。
- 不保留旧版本兼容：删除废弃设置、默认值和 shim，测试可直接改为新行为；但不要借升级改变产品范围。
- 本轮开发机和 CI 固定 Node 24.23.0；第 5 批升级到 Electron 45.6.1 后，桌面 Main、Host（`utilityProcess.fork`）内置同一版本。桌面/Host 和构建脚本都使用 `@types/node` 24 系列，不升 26。第 1 批记录当前 Electron 44.7.0 的运行时版本，第 5 批断言 24.23.0。
- 每批更新所有 pin 位置，执行 `pnpm install`，确认 `pnpm-lock.yaml` 变化只包含目标包及必要传递依赖。传递依赖覆盖统一写在 `pnpm-workspace.yaml` 的顶层 `overrides`，并用 `pnpm why` 和锁文件路径核对实际影响。优先让 semver 范围解析到修复版本；必须 override 时按父路径 scoped，例如只覆盖 `@earendil-works/pi-coding-agent>minimatch`，不要用一个全局 `minimatch: 11.0.10` 把 electron-builder 的 3/5/9 路径强制到 11。`tar`/`glob` 先随 electron-builder/asar 升级，再决定是否 scoped override。
- 每批至少执行：`pnpm lint`、`pnpm typecheck`、目标包测试、`pnpm test`、`pnpm build`；改到覆盖率配置时加 `pnpm test:coverage`；改到桌面或打包时加 `pnpm desktop:pack:win`。
- 最终执行 `pnpm verify:boundaries`、`pnpm verify:workspace-deps`、`pnpm verify:vendor`、`pnpm verify:docs`、`pnpm verify:secrets`、`pnpm skills:audit`。
- 提交前使用[预推送检查](../../../.agents/skills/mcu-pre-push-checks/SKILL.md)，检查 `git diff --check`、密钥和构建产物；没有明确指示不 push、不合并，人工负责最终批准。

## 批次

### 0. 基线与安全分诊

- [x] 记录当前 HEAD、工作树状态、`pnpm outdated` 和**完整** `pnpm audit --json`。
- [x] 按 Host 生产、Electron 运行时、DSH 浏览器交付物、构建工具链四组列 advisory、路径、severity、patched 版本、关闭批次。
- [x] 建立版本台账：声明版本、锁定版本、实际安装版本、目标版本、所属批次。
- [x] 创建独立 worktree；确认 Node、pnpm、Electron 和打包基线可复现。
- **验收**：目标版本表与 `package.json`/锁文件一致；所有 critical/high 都有明确关闭批次或可达性证据。

### 1. Node 24.23.0、pnpm 12、锁文件和打包流程

- [x] `.nvmrc` 改为 `24.23.0`，`engines.node` 改为 `>=24.23.0`，CI 的 `node-version` 改为 `24.23.0`；开发和 CI 使用独立 Node 24.23.0，桌面运行时使用 Electron 45.6.1 内置的同一 Node 24.23.0。
- [x] `packageManager` 改为 `pnpm@12.26.0`，CI 的 pnpm 版本同步为 `12.26.0`。
- [x] `@types/node` 保持 24 系列（当前 24.19.2 或最新 24.x），不升 26；桌面 Main、Host 和构建脚本使用同一 Node 24 类型基线。
- [x] 在[工作区 overrides](../../../pnpm-workspace.yaml) 增加 `cross-spawn >=7.1.2`，先关闭打包工具链 critical；dompurify、zod、ws、minimatch、fast-xml-parser 留给第 2 批安全热修。
- [x] 记录当前 Electron 44.7.0 的 Main/Host `process.versions.node`，并把断言脚本先建立起来；第 5 批升级到 Electron 45.6.1 后再断言为 24.23.0。Host 通过 [utilityProcess.fork](../../../apps/desktop/src/electron-host.ts) 启动。
- [x] 本轮不升级 Node 26；在“例外与判定”记录“工具链明确要求 Node 26 时再单独升级开发环境”。
- [x] 重新生成锁文件，验证 `pnpm install --frozen-lockfile`、`pnpm build`、`pnpm test` 和 `pnpm desktop:pack:win` 的 `pnpm deploy --prod` 行为；打包流程保持现有白名单和标记检查。
- [x] 建立原生模块加载探针的基础形态，先对当前 Electron 44.7.0 跑通；第 5 批在 Electron 45.6.1 下复跑。
- **验收**：开发和 CI 的 Node 24.23.0 一致；当前 Electron 44.7.0 的运行时版本有记录，第 5 批在 45.6.1 下断言 24.23.0；`pnpm install --frozen-lockfile`、deploy 和打包流程可复现；cross-spawn critical 为 0，其他安全项有第 2 批关闭计划。若 pnpm 12 有未修复的 deploy 阻塞，记录证据后再决定是否临时使用 `11.29.0`。

### 2. 安全热修（剩余 high/moderate）

- [x] 先尝试 `pnpm update` 让 provider SDK 的 semver 范围解析到修复版本；只有 Pi 精确 pin 不允许时才 override。
- [x] 在[工作区 overrides](../../../pnpm-workspace.yaml) 顶层按父路径 scoped 修复：`dompurify 3.5.1`、`zod 4.6.7`、`ws 8.23.1`、Pi 路径的 `minimatch 11.0.10`；`fast-xml-parser` 直接升 5.12.1。electron-builder 的 minimatch/tar/glob 留给第 5 批随工具链升级，不用全局 override 改旧 major。
- [x] 检查 `pnpm why dompurify zod ws minimatch fast-xml-parser` 和锁文件路径，确认修复覆盖 Host、DSH 和构建工具链。
- [x] 运行 board、runtime-pi、DSH 构建和 `pnpm test`；`pnpm audit --json` 中 critical 归零，可独立修复的 high 归零；Electron/Vite/DSH 尚待后续批次的高危项保留记录。
- **验收**：critical 为 0；可独立修复的 high 为 0；其余 high 有批次和负责人。此批不把 Electron 44 的 high 当作已解决。

### 3. TypeScript 7、tsdown 0.23.8、Vite 8 与 Vitest 5

- [x] TypeScript 7.0.2：迁移 `tsconfig`、project references、tests/scripts/renderer 配置。补齐 `apps/desktop` 到 `apps/agent-host` 的 project reference，并给 `hardwareKnowledgeTarget` 加显式返回类型。
- [x] TypeScript 7 native compiler 不再提供旧 JS compiler API：保留 dev-only `typescript6` alias 6.0.3，供 `scripts/lib/typescript-imports.ts`、边界检查、compiler-API 测试和 DSH `branding.mjs`/`knowledge-panel.mjs` 使用；dependency-cruiser 18.9.0 通过 `packageExtensions` 使用 TS 6.0.3。产品 `tsc` 仍是 TS 7.0.2，后续迁移到 Babel/esbuild 后移除 alias。
- [x] 同批升级 `tsdown` 0.23.8。0.22.2 的 peer 只到 TypeScript 6；0.23.8 与当前 DSH 源码构建通过，DSH 本地 peer 使用 TS 6.0.3。不保留产品编译的 TS 6 依赖。
- [x] Vite 8.4.1：迁移桌面 renderer 和 DSH 构建配置，删除 Vite 8 下多余的 `inlineDynamicImports`；`pnpm build` 与 `pnpm desktop:dsh:build` 通过。
- [x] Vitest 5.1.2 与 `@vitest/coverage-v8` 5.1.2：迁移测试配置，`pnpm test` 通过；运行 **`pnpm test:coverage`**，[vitest.config.ts](../../../vitest.config.ts) 的 75/75/75/65 阈值实际执行并通过。
- [x] oxlint 1.96.0、dependency-cruiser 18.9.0、Playwright 1.65.2、lefthook 2.3.1。
- [x] secretlint 14.1.0：移除废弃 preset 包，保留 `.secretlintrc` 的规则 ID，`pnpm verify:secrets` 通过。
- **验收**：工具链全部为最新稳定版；TS 7、tsdown 0.23.8 和 DSH 构建同批通过；dev-only TS6 alias 有文档和后续移除计划；覆盖率阈值有实际执行记录。

### 4. 生产库与安全复核

- [x] `yaml` 2.9.1、`diff` 9.0.0、`koffi` 3.4.0 已落地；`fast-xml-parser` 复核仍为 5.12.1。`pnpm why` 确认 koffi 只有 3.4.0；`diff` 8.0.4 只由 Pi 传递保留，`yaml` 2.9.0 只由 Pi/DSH 源码保留。
- [x] `packages/board`、`packages/runtime-pi`、`apps/agent-host/tests/turn-changes.test.ts`、`apps/desktop/tests/user-terminals.test.ts`、`packages/sandbox/tests/win32-units.test.ts` 共 29 个文件 / 300 用例通过；全量 `pnpm test` 285 个文件 / 2493 用例通过；`pnpm build` 与 `pnpm desktop:pack:win` 通过，Koffi 3.4.0 在 Electron 44.7.0 运行时探针中加载，打包产物包含 `@koromix/koffi-win32-x64`。
- [x] `pnpm audit --json`：0 critical，21 high（Electron 1、tar 20），5 moderate，1 low；Host 生产 0，DSH 交付物无 high/critical（uuid moderate、katex low），Electron 与 tar 的 high 留第 5 批。
- **验收**：生产依赖全部到目标版本；锁文件变化可解释；未关闭项仍有批次。

### 5. Electron 45 与打包

- [x] Electron 45.6.1、electron-builder 26.18.0、`@electron/asar` 4.3.4 已落地。`@electron/asar` 4.3.4 的 `listPackage` 与打包脚本兼容。
- [x] `pnpm verify:electron-runtime` 现在断言 Node 24.23.0 / Electron 45.6.1；开发运行时与打包后的 `resources`（`app.asar` + `app.asar.unpacked`）探针均通过。第 1 批记录的 Electron 44.7.0 / Node 24.21.0 已由 45.6.1 / 24.23.0 取代。
- [x] `node-pty` 保持 1.2.0-beta.19：stable 1.1.0 早于当前 beta.15，且 beta 线带 ConPTY 1.25.260303002 与 Windows 修复；beta.19 的 ConPTY/OpenConsole 已复制到 `build/Release/conpty`。`node-pty` 与 `@koromix/koffi-win32-x64` 都在 `app.asar.unpacked`，`npmRebuild: false` 保持不变。
- [x] 打包配置/脚本的 `listPackage`、图标、`signAndEditExecutable`、NSIS 与版本信息复核通过；exe/安装器 `VersionInfo` 有 McuStudio Harness、0.0.0、McuStudio。
- [x] 原生模块探针改为实际 `require` `node-pty`/`koffi` 并 `koffi.load('kernel32.dll')`，支持 `--resources` 直接探测打包产物；不再只检查模块路径。
- [x] `pnpm desktop:pack:win` 通过：`app.asar` 8586 个条目，Pi 全家桶 1.8.0，无自家 `src/tests`，`embeddedskills` 在 asar 外；安装包 141,376,742 字节（第 4 批 140,033,875）。
- [x] 构建工具链：用 `app-builder-lib>tar: 8.0.2` 和 `node-gyp>tar: 8.0.2` 清掉 tar 的 20 个 high，重新打包通过；剩余 4 moderate（uuid、minimatch ×2、glob）和 1 low（katex），无 critical/high。
- **验收**：安装包成功生成，exe/安装器图标和版本信息正确，`node-pty`/`koffi` 在目标 Electron 下实际加载；构建工具链 0 critical、0 high，Host 生产 `pnpm audit --prod` 为 0。

### 6. DSH 最新稳定版与 React 19

- [x] 上游没有 stable tag：最新 RC 是 `dsh-v0.2.2-rc.5`（`9c2670d3bce5275e0d1610272958121af87787bb`，2026-11-18），最新 tag 是 `dsh-v0.2.3-alpha.3`。按评审选择 RC5，不使用 alpha.3，也不保留旧固定提交。
- [x] 同步 `vendor/dsh-frontend` 源码到 RC5：本批验证 2558 个本地输入；`manifest.json` 更新 commit 与 SHA-256；56 个本地 overlay 中 42 个干净合并、2 个手工合并、12 个本地新增保留，并补齐 FenceBlocks、diff-fence、terminal、office-kit、deepseek-account 等新输入。
- [x] 更新 `vendor-provenance.json`、`vendor-provenance.md`、`THIRD_PARTY_NOTICES.md`；DSH-024 与当前前端基线指向 RC5，MIT/OFL 许可和本地修改说明保留。
- [x] `tsdown` 0.23.8 与 TS 7 兼容已在第 3 批完成，无临时 TS 6 产品依赖。
- [x] React 仍为 18.3.1：RC5 源码仍声明 React 18，按评审不升 React 19，避免在 DSH 与服务端 UI 中混入两套 React。React 19 作为后续 DSH 0.2.3+ 迁移项保留。
- [x] `pnpm desktop:dsh:build`、`node vendor/dsh-frontend/build.mjs --verify`、`pnpm verify:vendor` 通过；`pnpm test` 285 个文件 / 2493 用例通过；`pnpm desktop:pack:win` 通过，安装包 141,434,601 字节。
- [x] DSH 浏览器交付物 `pnpm audit --json`：0 critical / 0 high；剩余 uuid moderate、katex low（构建工具链另有 minimatch/glob moderate）。
- **验收**：DSH 来源台账完整，构建与路由资产校验通过；React 19 按评审明确推迟，因此“仅一份 React 19”本轮不适用；DSH 交付物 critical/high 为 0。

### 7. 最终验收

- [x] `pnpm install --frozen-lockfile` 通过。
- [x] `pnpm lint`、`pnpm typecheck`、`pnpm test`、**`pnpm test:coverage`**、`pnpm build` 通过；全量 285 个测试文件 / 2493 个用例通过，覆盖率 statements 87.93%、branches 81.14%、functions 93.14%、lines 92.23%。
- [x] `pnpm desktop:dsh:build` 和 `node vendor/dsh-frontend/build.mjs --verify` 通过（2558 个 DSH 输入）。
- [x] `pnpm desktop:pack:win` 通过；`app.asar` 8586 个条目，Pi 1.8.0，无自家 `src/tests`，`embeddedskills` 在 asar 外。
- [x] `pnpm verify:boundaries`、`pnpm verify:workspace-deps`、`pnpm verify:vendor`、`pnpm verify:docs`、`pnpm verify:secrets`、`pnpm skills:audit` 通过（技能审计 0 error / 2 个既有 warning）。
- [x] 完整 `pnpm audit --json`：0 critical、0 high、4 moderate（uuid、minimatch ×2、glob）、1 low（katex）；`pnpm audit --prod` 为 0。Host、Electron、DSH 交付物 critical/high 为 0；构建工具链 high 已用 scoped tar 8.0.2 清除。
- [x] 更新[开发运行](../../development.md#开发运行)的 Node/pnpm 版本、[检查矩阵](../../testing.md#测试与检查)的 Electron 探针、[架构](../../architecture.md#架构)的 Pi/DSH 边界；没有新增公开文件，`docs/public-manifest.json` 无需变化。
- [x] 最终版本台账、安装包体积和例外项见下节；等待人工审核后合并。

## 最终版本台账

| 项 | 结果 |
|---|---|
| Node / pnpm | 24.23.0 / 12.26.0（CI、开发机、Electron 45.6.1 内置 Node 一致） |
| TypeScript / tsdown | 7.0.2 / 0.23.8；dev-only `typescript6` 6.0.3 |
| Electron / electron-builder / asar | 45.6.1 / 26.18.0 / 4.3.4 |
| Vite / Vitest / coverage | 8.4.1 / 5.1.2 / 5.1.2 |
| Playwright / oxlint / dependency-cruiser | 1.65.2 / 1.96.0 / 18.9.0 |
| lefthook / secretlint / esbuild | 2.3.1 / 14.1.0 / 0.28.2 |
| Pi / koffi / node-pty | 1.8.0 / 3.4.0 / 1.2.0-beta.19 |
| yaml / diff / fast-xml-parser | 2.9.1 / 9.0.0 / 5.12.1 |
| DSH / React | 0.2.2-rc.5（`9c2670d3bce5275e0d1610272958121af87787bb`）/ 18.3.1 |
| 安全（完整 / `--prod`） | 0 critical、0 high / 0 全部 |
| Windows 安装包 | 141,434,435 字节；`McuStudio Harness` 0.0.0 |

例外项见下节“例外与判定”。

## 风险与回退

| 风险 | 处理 |
|---|---|
| Electron 45 原生模块 ABI、`node-pty`/`koffi`、ConPTY 打包 | 单独一批；先跑实际加载探针，再打包；失败可单独回退该批 |
| TypeScript 7 / tsdown 0.23.8 / Vite 8 / Vitest 5 迁移 | 同一批但分步提交；先 typecheck，再 test/build/coverage |
| TypeScript 7 native compiler API 与 dependency-cruiser | dev-only `typescript6` alias + dependency-cruiser `packageExtensions`；后续迁移到 Babel/esbuild 后移除 |
| React 19 与 DSH vendor 版本不一致 | 与 DSH 批次协同；最终检查 DSH 产物和桌面包的 React 解析 |
| pnpm 12 锁文件或 `deploy --prod` 变化 | 第 1 批先验证 deploy 和打包；记录实际退出码 |
| DSH 上游不稳定或不可达 | 保留当前固定提交，记录阻断；不把 vendor devDeps 当独立升级项 |
| npm registry 超时 | 使用持久 `MCU_PACK_STORE_DIR` 重试；仍失败则报告“网络阻断”，不声称通过 |

## 例外与判定

- `@secretlint/secretlint-rule-preset-recommend` 不升级，直接随 secretlint 14 移除。
- `typescript6` alias 只用于 compiler-API 工具和测试，不进入产品编译或交付；迁移到 Babel/esbuild 后移除。
- dependency-cruiser 18.9.0 通过 `packageExtensions` 固定 TypeScript 6.0.3，避免 TS 7.0 尚不受其支持。
- 本轮统一 Node 24.23.0：开发/CI 独立安装，Electron 内置同一版本；`@types/node` 保持 24 系列。Node 26 只在以后工具链明确要求时另开开发环境升级批。
- `@types/react`/`@types/react-dom` 只在 React 19 批次升级。
- React 19 本轮不升级：DSH `0.2.2-rc.5` 仍声明 React 18；等待 DSH 0.2.3+ 的 React 19 迁移，避免在 DSH 与服务端 UI 中混入两套 React。
- DSH vendor 内的 devDependencies 不逐个升级；随 DSH 源码整体更新。
- `node-pty` 固定 1.2.0-beta.19：stable 1.1.0 早于当前 beta 线，会回退 ConPTY 1.25.260303002；已在 Electron 45.6.1 下实际加载。
- `cross-spawn` 8.0.0 只在 electron-builder 工具链 peer 验证通过后采用；否则至少 7.1.2。
- 构建工具链 tar 固定 8.0.2；剩余 minimatch/glob/uuid/katex 低级别项见台账。
- 所有例外必须在最终版本台账中写明当前值、原因和验证结果。
