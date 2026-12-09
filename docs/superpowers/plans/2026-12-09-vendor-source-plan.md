# 厂商源与独立厂商仓目录实施计划

**状态**　评审问题修复完成，待复审；真实平台 Release 联调和桌面端到端需环境确认。

**目标**　开源版知识库不再依赖测试环境后台。应用按厂商读取独立仓库发布的静态目录，知识库以顶部厂商切换展示，支持 GitHub、GitCode、Gitee 和本地目录源。

**依据**　[厂商源目录契约设计](../specs/2026-12-09-vendor-source-contract-design.md)、[知识库 Skill](../../subsystems/knowledge-skills.md)、[资源目录与下载](../../../apps/desktop/src/studio-assets.ts)、[桌面呈现](../../subsystems/desktop-renderer.md#工程资料与知识库)。

## 0. 范围、备份与已确认决策

### 0.1 本次范围

- 知识库目录、下载、安装和新建工程不读取 `MCU_ACCOUNT_API_BASE` 或 `MCU_KNOWLEDGE_CATALOG_URL`。
- 开源打包不强制配置 `MCU_ACCOUNT_API_BASE`：未配置时账号功能显示未配置或禁用，不阻塞启动、知识库和工程创建；账号后台服务本身不改造。
- 不 clone 厂商 Git 仓，不依赖中心后台；每厂商仓独立发布目录和归档。
- 不按厂商重组本机安装目录；现有 `skill_id` 已包含厂商前缀。

### 0.2 基线备份

- [x] `mcustudio-harness`：分支 `backup/test-environment-catalog`、标签 `backup/test-environment-catalog-2026-12-09`，提交 `9531acc5`。
- [x] `mcu-studio-assets-api`：分支 `backup/test-environment-studio-assets`、标签 `backup/test-environment-studio-assets-2026-12-09`，提交 `b4449ef`。
- [x] `chip-knowledge-puya`：标签 `backup/pre-vendor-source-2026-12-09`，提交 `c360612`。

### 0.3 已确认决策

- [x] 远程平台：GitHub、GitCode、Gitee 均支持；应用只认 HTTPS 目录地址，不绑定具体平台。
- [x] 体验：内置厂商索引；知识库使用顶部厂商 Tab；厂商之间不共用同一列表。
- [x] 版本：用户可见版本保持稳定，内容更新使用内部 `+N` 修订；列表默认合并显示，避免版本过多。
- [x] 兼容：不保留测试环境目录适配器作为生产来源；需要时可从备份分支或标签恢复。

## 1. 数据流与模块边界

```mermaid
flowchart LR
    A["厂商仓<br/>vendor.json + vendor-catalog.json"] --> B["应用厂商源注册表"]
    C["GitHub / GitCode / Gitee<br/>静态目录"] --> B
    D["本地打包输出目录"] --> B
    B --> E["顶部厂商 Tab"]
    E --> F["知识包安装 / 工程模板"]
    B --> G["按固定版本和指纹解析归档"]
```

| 模块 | 职责 |
| --- | --- |
| 厂商仓 | 维护 `vendor.json`、累积的 `vendor-catalog.json`、知识包与工程模板归档 |
| 发布脚本 | 打包当前归档；合并目录；用平台返回的下载地址生成 `archive.url`；上传到 Releases |
| 应用厂商源 | 保存源配置；解析三平台仓库地址；拉取并校验目录；缓存各源状态 |
| Main | 聚合目录；把带 `sourceIds` 的条目交给渲染层；按源下载归档 |
| 渲染层 | 顶部厂商切换；厂商源管理；知识库列表和新建工程弹窗 |

## 2. 契约摘要

完整契约见[厂商源目录契约设计](../specs/2026-12-09-vendor-source-contract-design.md)。实现必须遵守这些边界：

- **源形式**：HTTPS 厂商仓根、`vendor.json` 地址、`vendor-catalog.json` 地址，以及本地 `pack-studio-assets` 输出目录。本地源只接受相对归档路径，不能直接添加厂商仓根目录。
- **权威目录**：厂商仓根目录的 `vendor-catalog.json` 是权威副本；Release 只承载不可变归档；应用不依赖平台 `latest` 资产。
- **目录外层**：`mcustudio-vendor-catalog/1`，`vendor.id` 和 `vendor.name` 必填，`entries[].vendor` 必须等于 `vendor.id`；任何非法条目使整源失败并报告条目索引或 `assetId`。
- **条目字段**：以 [StudioAssetCatalogEntry](../../../apps/desktop/src/studio-assets.ts) 为准。knowledge 必须有 `skillId`、`packageId`、`target`、`contents`；project-template 必须有非空 `supports[]`。
- **版本**：知识包版本按 `module.json.skill.version` 与 `data/manifest.json.version` 一组独立维护，模板版本按 `template.json.version` 独立维护；内容更新使用 `+N` 修订；`assets:rev --series` 只提升知识包，`assets:rev --template` 只提升模板；`baseVersion` 和 `+N` 按数值排序，不使用 `localeCompare` 字典序。
- **累积目录**：`pack-studio-assets` 只产当前条目；`publish-release` 是唯一合并方，读取仓库根 `vendor-catalog.json`，同版本同内容幂等，同版本不同内容拒绝。
- **多源**：同指纹条目去重并记录 `sourceIds[]`；不同指纹同版本显示冲突；下载优先级为用户选择 > 本地源 > 源数组顺序。
- **安全**：远程源只允许 HTTPS；本地源只允许在源目录内的相对路径；本地 `local_only` 和 `distributable` 都可以从源目录安装，远程 `local_only` 一律拒绝。

## 3. 实施任务

### 任务 0　文档与基线

- [x] 三个仓库的基线分支/标签已建立。
- [x] 记录平台、索引、版本、兼容和 UI 决策。
- [x] 计划与契约加入 `docs/superpowers/README.md` 和 `docs/public-manifest.json`，工作树 `pnpm verify:docs` 通过。
- [ ] 提交计划及文档索引；提交前任务 0 不视为完成。

### 任务 1　厂商目录契约与发布脚本

**落点**　`chip-knowledge-puya` 的 `vendor.json`、`tools/build/pack-studio-assets.mjs`、新增 `tools/build/revision.mjs`、`tools/build/publish-release.mjs` 和平台适配器。

- [ ] 定义 `mcustudio-vendor-catalog/1` 的严格解析与校验：厂商身份、knowledge/template 必填字段、`supports[]`、`contents.sdk`、指纹、归档格式、大小和 URL 约束；非法条目整源失败。
- [ ] `pack-studio-assets.mjs` 只写当前构建的 `vendor-catalog.json`，使用相对归档路径；不负责累积历史。
- [ ] 新增 `assets:rev`：读取仓库根 `vendor-catalog.json`，`--series` 只把 knowledge 的 `module.json.skill.version` 与 `data/manifest.json.version` 同步提升到下一个 `+N`；`--template` 只提升 `template.json.version`；两者互斥，不要求知识包与模板版本相等，各自组内不一致时拒绝打包。
- [ ] `publish-release.mjs` 支持 `--platform github|gitcode|gitee`，读取/合并仓库根 `vendor-catalog.json`，上传归档，使用平台返回的 `browser_download_url` 生成最终条目。
- [ ] 发布脚本实现幂等重试、同版本冲突拒绝、部分上传恢复、资产名冲突检测和旧版本保留；`+` 在文件名和 URL 中使用 `%2B` 编码，Tag 采用 `assets-v<base>-r<N>` 形式并测试平台兼容性。
- [ ] `publish-release.mjs --dry-run --previous-catalog <file> --release-base-url <https-url>` 可在本地生成合并目录；没有合法 URL 时拒绝写目录；仓库根目录缺失时要求显式 `--allow-new`；旧目录损坏或缺条目时拒绝发布。
- [ ] 平台适配器分别覆盖 GitHub、GitCode、Gitee 的 Release 创建、鉴权、分页、限流、重试和资产 URL 字段；使用 mock fetch fixture 测试。
- [ ] 退役普冉仓旧发布入口：删除 `knowledge:pack`、`assets:upload` 和 `tools/build/upload-studio-assets.mjs` 的对外入口；将 `tools/build/lib/gitcode-release.mjs` 迁入 `publish-release` 的 GitCode adapter 并复用，adapter 测试通过后再删除旧 CLI 入口，不删除内部实现。
- [ ] `chip-knowledge-puya` 的 `README.md`、`docs/vendor-production.md` 和模板 `docs/vendor-production.md` 更新为 `assets:pack` / `assets:rev` / `assets:publish` 流程。
- [ ] README 增加“在 Studio 中添加厂商源”和“发布新版本”说明。

**通过条件**　首次发布：`assets:pack` 生成基础版本 `0.1.42`（内部修订 0），`publish-release --dry-run --allow-new` 创建仓库根目录；之后 `assets:rev --series` 生成 `0.1.42+1`、`0.1.42+2`，`assets:rev --template` 独立生成模板版本；`publish-release --dry-run` 的目录同时保留知识包和模板两个版本线；重复发布同版本同内容幂等成功，同版本不同内容失败，缺少 `--allow-new` 的首次发布失败。

### 任务 2　本地目录源适配器

**落点**　新增 `apps/desktop/src/vendor-sources/local.ts` 和本地归档读取函数；从 [studio-assets.ts](../../../apps/desktop/src/studio-assets.ts) 抽出可复用的条目字段校验，但不复用其回环后台限制。

- [ ] 读取本地 `vendor-catalog.json`，用 `realpathSync.native` 和 `lstatSync` 校验源目录；拒绝符号链接、junction、硬链接和多链接文件。
- [ ] 归档路径只接受相对路径；拒绝绝对路径、`..`、UNC 路径和越出源目录的真实路径。
- [ ] 复制归档到临时目录时核对声明字节数和 SHA-256；失败或中断清理临时文件。
- [ ] 非法条目导致整源失败并报告条目索引或 `assetId`，不得沿用 `entryAt` 的静默跳过行为。
- [ ] 本地源允许 `distribution: "local_only"` 和 `"distributable"`，两种都从源目录直接复制安装；远程源一律拒绝 `local_only`。
- [ ] 测试覆盖符号链接、junction、硬链接、`..`、UNC、绝对路径、大小不符和 SHA-256 不符。

**通过条件**　把 `build/release/puya-studio-assets` 添加为本地源后，知识库能列出普冉条目；安装时归档复制、大小和 SHA-256 校验全部通过；所有越界路径测试被拒绝。

### 任务 3　旧知识库目录链路退役

**落点**　[main.ts](../../../apps/desktop/src/main.ts)、[preload.cts](../../../apps/desktop/src/preload.cts)、[knowledge-skills-contract.ts](../../../apps/desktop/src/knowledge-skills-contract.ts)、[KnowledgePackagesPage.tsx](../../../apps/desktop/renderer/src/mcu/KnowledgePackagesPage.tsx)、[knowledge-install.ts](../../../apps/desktop/src/knowledge-install.ts)、[studio-project-resources.ts](../../../apps/desktop/src/studio-project-resources.ts)、`knowledge-catalog.ts`、旧测试和厂商仓模板。

- [ ] 删除 `knowledge-catalog.ts` 及其 `mcustudio-knowledge-catalog/0.1` 解析；把 `knowledge-install.ts`、`studio-project-resources.ts` 的 `KnowledgeCatalogEntry` 类型迁移到新的 `VendorCatalogEntry`。
- [ ] 删除 `KnowledgeCatalogRelease`/`KnowledgeCatalogView` 在 `knowledge-skills-contract.ts` 和 `KnowledgePackagesPage.tsx` 的旧使用；`KnowledgeLibraryApi` 只保留安装、移除和列表需要的接口。
- [ ] 删除 `desktop:knowledge-library-catalog` 和 `desktop:knowledge-library-download` IPC、`MCU_KNOWLEDGE_CATALOG_URL` 读取和旧下载临时目录逻辑。
- [ ] 从 `KnowledgeLibraryApi` 和 `preload` 删除 `catalog`、`download`；`KnowledgePackagesPage` 删除 `knowledgeLibrary` 回退列表和 `visibleKnowledgePackages` 旧路径。
- [ ] `vendor-workspace-template` 不再暴露旧 `pack-release.mjs` 作为发布入口；新模板只产出 `mcustudio-vendor-catalog/1`。把去普冉硬编码的 `pack-studio-assets.mjs`、`revision.mjs`、`publish-release.mjs` 和依赖库同步进模板，模板 `vendor.json` 补 `publish.catalog`，`package.json` 增加 `7zip-bin` 依赖和 `assets:pack` / `assets:rev` / `assets:publish`；`--series` 显式传入，默认输出 `build/release/<vendor>-studio-assets`。修改模板后重新导出 `workspace-template.json`，更新 `vendor-workspace-snapshot.ts` 的 `bundledVendorWorkspacePin`、快照测试和打包资源校验。
- [ ] 重写 `knowledge-library-ipc.test.ts`、`preload-bundle.test.ts`、`vendor-workspace-snapshot.test.ts` 和 `studio-project-runtime.test.ts` 的旧目录用例，迁移到厂商源 registry 或删除。
- [ ] 静态检查：`rg "MCU_KNOWLEDGE_CATALOG_URL|knowledge-library-catalog|knowledge-library-download|mcustudio-knowledge-catalog" apps/desktop` 无生产引用。

**通过条件**　应用不再包含测试环境目录入口；旧格式测试全部迁移或删除；知识库页面只通过 `studioAssets` + 厂商源工作。

### 任务 4　应用厂商源注册表、IPC 与工程创建运行时

**落点**　新增 `apps/desktop/src/vendor-sources/`；修改 [studio-project-runtime.ts](../../../apps/desktop/src/studio-project-runtime.ts)、Main、preload 和契约类型。

- [ ] `vendor-sources.json` 原子读写；校验格式、绝对路径、重复源、`revision`、启用状态和源数组顺序。
- [ ] 三平台仓库地址解析：GitHub、GitCode、Gitee 的 raw `vendor.json`；`ref` 依次尝试 `HEAD`、`main`、`master`；支持直接 `vendor.json` 或 `vendor-catalog.json` 地址。
- [ ] 每个源独立拉取、超时、重试和缓存；批量刷新使用 `Promise.allSettled`，一个源失败不影响其他源；缓存支持 TTL/ETag，刷新失败保留上次成功结果。
- [ ] 复用 [studio-assets.ts](../../../apps/desktop/src/studio-assets.ts) 的目录 2 MB、归档 512 MB 上限和重定向校验；重定向只允许 HTTPS，最终地址不能是 `file:`、回环或内网地址。
- [ ] `vendor-sources.json` 原子写入失败时保留旧配置，不产生半写入文件。
- [ ] 构建内存注册表：按 `vendor` 分组，同 `assetId + version + contentFingerprint` 去重并记录 `sourceIds[]`；不同指纹标记冲突。
- [ ] 按 `skillId + version + contentFingerprint` 提供精确归档解析，供旧工程锁和新建工程使用；记录实际选中的源。
- [ ] `studio-project-runtime.ts` 注入 vendor registry，删除 `catalogBase()`、`refreshEntries()`、`loadEntries()`、`requireCatalogBase()` 和 `MCU_ACCOUNT_API_BASE`；`ensureTemplate`、`prepareKnowledge`、`knowledgeArchive` 全部通过 registry 精确解析并下载。
- [ ] `studio-project-runtime.test.ts` 删除 `MCU_ACCOUNT_API_BASE` 在线目录用例，改为本地源、远程源和 registry fixture；补“无后台新建工程”回归。
- [ ] 新增 IPC：`desktop:vendor-sources-list`、`-pick-directory`、`-add`、`-update`、`-remove`、`-refresh`；`desktop:studio-assets-catalog` 返回 `VendorCatalogView`。
- [ ] `studioAssets.download` 增加可选 `sourceId`；`sourceId` 不存在或冲突时返回明确错误。

**通过条件**　单元测试覆盖三平台 URL、源配置原子写入与 revision 冲突、单源失败、同版本冲突、旧版本保留和多源优先级；工程创建不再访问后台目录。

### 任务 5　渲染层与顶部厂商 Tab

**落点**　[KnowledgePackagesPage.tsx](../../../apps/desktop/renderer/src/mcu/KnowledgePackagesPage.tsx)、新增 `VendorSourcesDialog.tsx`、[ProjectCreationDialog.tsx](../../../apps/desktop/renderer/src/mcu/ProjectCreationDialog.tsx)。

- [ ] 知识库页面增加顶部厂商 Tab，默认选中上次使用或第一个可用厂商；搜索、类型筛选和已安装筛选只作用于当前厂商。
- [ ] 列表按 `assetId + baseVersion` 归并，默认显示最新 `+N` 修订，历史修订折叠；旧修订显示“可更新”，新建工程只让用户选择基础版本对应的最新修订。
- [ ] “厂商源管理”弹窗支持 HTTPS、本地目录、启用/禁用、刷新、移除，并显示每个源的状态、条目数和更新时间。
- [ ] 本地目录源的 `local_only` 和 `distributable` 条目都显示“从本地安装”按钮；远程源的 `local_only` 不进入列表。`localOnly` 只表示资源来源，不再等同于“隐藏”。
- [ ] 没有源的已安装资源自动进入“本机已安装”分组，保证升级后仍可查看和卸载。
- [ ] `MISSING_STUDIO_ASSET_CATALOG` 文案改为“未添加厂商源，请添加厂商仓库或本地目录”。
- [ ] 新建工程弹窗使用的资产只来自当前厂商和当前基础版本的最新修订。

**通过条件**　Render 层测试覆盖厂商切换、源管理、空状态、已安装回退、版本归并和“可更新”状态。

### 任务 6　打包与账号配置解耦

**落点**　`scripts/lib/desktop-pack-files.mjs`、`scripts/desktop-pack.mjs`、[main.ts](../../../apps/desktop/src/main.ts)、`.env.example`、`tests/desktop-pack-files.test.ts`、`apps/desktop/tests/env-file.test.ts`、`.agents/skills/mcu-dependency-upgrade/SKILL.md` 和开发文档。

- [ ] `stageDesktopAccountEnv` 在 `.env` 未配置 `MCU_ACCOUNT_API_BASE` 时返回空结果，不再让 `pnpm desktop:pack:win` 失败。
- [ ] `desktop-account.env` 变为可选资源；未配置时不写该文件，打包后校验也接受文件缺失。
- [ ] `accountServiceBaseUrl` 删除开发环境回落测试地址；未配置时账号 `state()` 返回 `authenticated: false` 和未配置提示，登录类调用返回明确错误。
- [ ] `.env.example` 删除测试后台地址，保留空值或注释示例。
- [ ] 更新 `docs/development.md` 的打包说明、`docs/security.md` 的资源源边界和 `docs/testing.md` 的联调路径。
- [ ] 更新 `.agents/skills/mcu-dependency-upgrade/SKILL.md`、`tests/desktop-pack-files.test.ts` 和 `apps/desktop/tests/env-file.test.ts` 中“打包必须配置 `MCU_ACCOUNT_API_BASE`”的旧前提。
- [ ] 打包冒烟测试覆盖“无 `.env` 账号地址仍能构建和启动”。

**通过条件**　干净机器不配置任何后台地址即可完成桌面打包和启动；知识库和工程创建可用；账号页显示未配置而不是崩溃。

### 任务 7　三平台发布、索引与开源文档

- [ ] `vendor-index.json` 纳入桌面资源并在打包脚本中校验；默认空数组，真实普冉地址可用后再填。
- [ ] GitHub、GitCode、Gitee 平台适配器和 fixture 完成；资产名冲突、分页、限流、重试和部分上传恢复有测试。
- [ ] 普冉仓提供三平台发布命令或 CI 示例；发布脚本使用平台返回的下载地址，不在应用端拼接平台 URL。
- [ ] 更新 `docs/product.md` 的厂商 Tab、厂商源管理、无后台知识库验收；更新 `docs/architecture.md` 第 57 行的资源读取说明。
- [ ] 更新 `docs/subsystems/knowledge-skills.md` 的安装来源和 `docs/subsystems/desktop-renderer.md` 的知识库展示说明。
- [ ] 更新 `apps/desktop/resources/vendor-workspace-template/v1/docs/vendor-production.md` 和 `chip-knowledge-puya/docs/vendor-production.md` 的旧发布命令。
- [ ] 更新 `.env.example`、`docs/development.md`、`docs/security.md`、`docs/testing.md` 和厂商仓 README。

**通过条件**　干净用户数据目录、未设置 `MCU_ACCOUNT_API_BASE` 和 `MCU_KNOWLEDGE_CATALOG_URL` 时，添加本地普冉源可用；远程验收使用可控的本地 HTTPS fixture 或测试服务，不依赖真实 GitHub/Gitee；`vendor-index` 为空时明确要求手动添加源。

### 任务 8　回归与验收

- [ ] 运行 `pnpm lint`、`pnpm typecheck`、`pnpm test` 和 `pnpm verify:docs`；按检查矩阵补齐知识库与下载相关定向测试。
- [ ] 单元测试：目录格式、厂商身份、路径边界、版本冲突、单源故障、缓存失效、三平台地址解析、发布脚本幂等与恢复。
- [ ] 集成测试：本地源安装知识包、从工程模板新建工程、旧工程锁按版本和指纹重新解析、移除源后已安装资源仍可见。
- [ ] 安全测试：符号链接/junction/硬链接逃逸、本地 `..`/UNC/绝对路径、远程重定向到 `file:`/回环/内网、catalog 和归档大小上限、非法条目整源失败。
- [ ] 远程验收使用可控的本地 HTTPS fixture 或测试服务，不依赖真实 GitHub/Gitee 网络；缓存 TTL/ETag 失效行为有测试。
- [ ] 真实桌面验收仅在用户明确要求时执行；本计划不自动运行 Electron/Playwright E2E。

## 4. 验收标准

| 场景 | 通过条件 |
| --- | --- |
| 无后台启动 | 不配置 `MCU_ACCOUNT_API_BASE`、`MCU_KNOWLEDGE_CATALOG_URL`，应用可进入知识库并显示已安装资源 |
| 无后台新建工程 | 从本地厂商源选择知识包和工程模板，`studio-project-runtime` 不访问任何后台目录即可完成预览和创建 |
| 开源打包 | 无 `.env` 账号地址时 `pnpm desktop:pack:win` 成功，账号入口显示未配置，知识库可用 |
| 本地厂商源 | 添加普冉打包目录后仅显示普冉条目，可安装知识包、可新建工程；`local_only` 条目显示“从本地安装” |
| 旧链路退役 | `apps/desktop` 无 `MCU_KNOWLEDGE_CATALOG_URL`、`knowledge-library-catalog`、`knowledge-library-download` 或旧 `mcustudio-knowledge-catalog/0.1` 生产引用 |
| 多厂商切换 | 添加第二个厂商源后顶部出现两个厂商 Tab，切换后列表互不混入 |
| 同版本更新 | 发布 `0.1.42+1` 和 `0.1.42+2` 后列表只显示一个 `0.1.42` 条目并默认选 `+2`；工程绑定 `+1` 的旧工程仍可解析 |
| 累积目录 | 发布新版本后旧版本条目和归档仍存在，旧工程可重新下载 |
| 单源故障 | 一个源超时或格式错误时只显示该源错误，其他厂商仍可刷新和安装 |
| 多源同名 | 同指纹条目去重并显示多个来源；不同指纹同版本显示冲突，下载按明确优先级选择 |
| 安全边界 | 远程源不能引用本地文件；归档路径不能越出源目录；目录和归档校验失败时终止安装 |

## 5. 风险与回滚

- **旧版本不可达**：发布脚本必须累积目录；同版本同内容幂等，同版本不同内容拒绝。旧工程重新安装失败时，从备份标签恢复旧后台链路并重新生成目录。
- **本地目录路径逃逸**：本地适配器必须用真实路径和文件身份检查，不能只做字符串前缀判断；Windows junction 和硬链接纳入测试。
- **目录格式分叉**：生产只允许 `mcustudio-vendor-catalog/1`；旧 `mcustudio-knowledge-catalog/0.1` 只存在于旧仓历史，不进入新模板或应用解析。
- **厂商身份冲突**：同一 `vendor.id` 来自多个源时，UI 分别显示来源并允许禁用；不同内容指纹的同版本条目显示冲突，不静默选择。
- **账号可选配置回归**：未配置账号地址时，除账号页外的功能和打包都必须正常；用无 `.env` 的干净构建验证。
- **回滚**：`mcustudio-harness` 回到 `backup/test-environment-catalog` 标签，`mcu-studio-assets-api` 回到 `backup/test-environment-studio-assets` 标签；普冉仓回到 `backup/pre-vendor-source-2026-12-09`。

## 6. 不在本次范围

- 删除或修改 `mcu-studio-assets-api` 后台仓；本计划只让应用不再依赖它。
- 厂商源签名和公钥固定；作为后续增强项。
- 按厂商拆分本机安装目录；现有 `skill_id` 已包含厂商前缀，暂不迁移。
- 从当前打开的厂商工作区自动发现并添加本地源；后续可复用本计划的 `kind: directory`。
- 云端厂商索引服务和厂商源评分/推荐；本次只做内置静态索引。
