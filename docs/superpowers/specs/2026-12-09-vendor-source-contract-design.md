# 厂商源目录契约设计

**状态**　方案评审后确定，作为厂商源实现的契约基线。

**范围**　定义厂商仓如何发布 `vendor-catalog.json`、应用如何解析多厂商源、版本修订如何表达、累积目录如何合并，以及安全边界。实现任务见[厂商源与独立厂商仓目录实施计划](../plans/2026-12-09-vendor-source-plan.md)。

## 1. 源的形式与权威目录

| 源形式 | 输入示例 | 读取顺序 |
| --- | --- | --- |
| HTTPS 厂商仓根 | `https://github.com/<owner>/chip-knowledge-puya` | `vendor.json` → `publish.catalog` |
| HTTPS `vendor.json` | `https://raw.githubusercontent.com/<owner>/chip-knowledge-puya/HEAD/vendor.json` | 同目录相对路径的 `publish.catalog` |
| HTTPS 目录地址 | 任意 `vendor-catalog.json` 的 HTTPS URL | 直接读取并校验厂商信封 |
| 本地目录 | 打包输出目录，如 `build/release/puya-studio-assets` | 必须包含 `vendor-catalog.json`；只接受相对归档路径 |

- **权威目录是厂商仓根目录的 `vendor-catalog.json`**。Release 只承载不可变的归档资产；应用不依赖平台 `latest` 资产。
- 本地目录源只用于厂商开发、离线和 CI 验证，读取的是 `pack-studio-assets` 输出目录；远端仓库根目录的目录文件使用 HTTPS 绝对归档地址，不能作为本地目录源。
- 内置厂商索引可以给仓库地址或目录地址；如果同时给 `vendor.json` 和目录地址，以目录地址为准，并校验两者厂商身份一致。
- 应用不 clone 厂商 Git 仓，不访问厂商仓库文件系统，只通过 HTTPS 读取目录和归档。

## 2. `vendor.json`

```json
{
  "format": "mcu-vendor-workspace/1",
  "vendor": "puya",
  "name": "普冉",
  "template": { "id": "vendor-knowledge", "version": 1 },
  "tools": { "interfaceVersion": 1 },
  "publish": { "catalog": "vendor-catalog.json" }
}
```

`publish.catalog` 是相对 `vendor.json` 所在目录的路径；直接填 `vendor-catalog.json` URL 的源不需要该字段。

## 3. `vendor-catalog.json`

完整外层：

```json
{
  "format": "mcustudio-vendor-catalog/1",
  "vendor": { "id": "puya", "name": "普冉", "homepage": "https://github.com/<owner>/chip-knowledge-puya" },
  "generatedAt": "2026-12-09T00:00:00.000Z",
  "entries": []
}
```

`vendor.id` 必填且匹配 `^[a-z][a-z0-9-]{0,47}$`；`vendor.name` 必填非空；`homepage` 可选，出现时必须是 HTTPS URL。每条 `entries[].vendor` 必须等于 `vendor.id`，否则整源失败并报告条目索引或 `assetId`。目录对象其余字段为 `format`、`generatedAt`、`entries`；不认识的顶层字段忽略，不认识的条目字段不影响必需字段校验。

knowledge 条目必须带 `assetId`、`skillId`、`packageId`、`kind`、`version`、`title`、`vendor`、`distribution`、`contentFingerprint`、`target`、`contents` 和 `archive`。`contents` 必填，但 `contents.sdk` 可以缺失：缺失时知识包仍可安装和查询，不能新建工程，UI 显示“缺少新建工程所需的 SDK 信息”。project-template 条目必须带 `assetId`、`kind`、`version`、`title`、`vendor`、`templateKind`、`supports[]`、`distribution`、`contentFingerprint` 和 `archive`；`supports[]` 不得为空。字段定义以 [StudioAssetCatalogEntry](../../../apps/desktop/src/studio-assets.ts) 为准。

knowledge 条目示例：

```json
{
  "assetId": "puya.py32f072e",
  "skillId": "kb-mcu-puya-py32f072e",
  "packageId": "puya.py32f072e",
  "kind": "knowledge",
  "version": "0.1.42+2",
  "title": "普冉 PY32F072E 知识包",
  "vendor": "puya",
  "vendorDisplayName": "普冉",
  "distribution": "distributable",
  "license": "Vendor terms",
  "tags": ["MCU", "PY32F072E"],
  "contentFingerprint": "sha256:...",
  "target": { "kind": "mcu-series", "vendor": "puya", "series": "PY32F072E", "parts": ["PY32F072R1BT7-E"] },
  "contents": {
    "documents": [{ "kind": "datasheet", "title": "PY32F072E 数据手册", "version": "1.2" }],
    "sdk": { "version": "1.1.2", "root": "references/sources/sdk", "libraries": ["HAL", "LL"], "toolchains": ["MDK-ARM", "IAR"] },
    "devicePacks": [{ "id": "Puya.PY32F0xx_DFP", "version": "1.2.6" }]
  },
  "archive": {
    "url": "https://github.com/<owner>/chip-knowledge-puya/releases/download/assets-v0.1.42-r2/puya.py32f072e-0.1.42%2B2.7z",
    "archiveFormat": "7z",
    "sha256": "sha256:...",
    "bytes": 12345678
  }
}
```

project-template 条目示例：

```json
{
  "assetId": "puya",
  "kind": "project-template",
  "version": "0.2.10",
  "title": "普冉固件工程模板",
  "vendor": "puya",
  "vendorDisplayName": "普冉",
  "templateKind": "starter",
  "distribution": "distributable",
  "license": "BSD-3-Clause",
  "tags": ["基础工程"],
  "contentFingerprint": "sha256:...",
  "supports": [{
    "series": "PY32F072E", "part": "PY32F072R1BT7-E", "packageName": "LQFP64",
    "library": "HAL", "toolchain": "MDK-ARM", "sdkVersion": "1.1.2",
    "devicePack": "Puya.PY32F0xx_DFP.1.2.6"
  }],
  "archive": {
    "url": "https://github.com/<owner>/chip-knowledge-puya/releases/download/assets-v0.2.10-r0/puya-0.2.10.7z",
    "archiveFormat": "7z",
    "sha256": "sha256:...",
    "bytes": 12345678
  }
}
```

约束：

- 目录是累积的：旧版本条目不能因为新版本发布而消失，保证已有工程锁仍可按版本和指纹重新获取归档。
- `archive.url` 在远程目录中必须是 HTTPS 绝对地址；本地目录只允许相对路径，且路径必须位于源目录内。
- 同 `assetId + version`（完整字符串）不同内容指纹拒绝发布。
- 公开源只能发布 `distribution: "distributable"` 的条目；`local_only` 只允许来自本地目录源。
- 任何非法条目导致整源失败并报告条目索引或 `assetId`，不得静默跳过形成“少一半条目仍显示正常”的目录。

## 4. `vendor-sources.json`

```json
{
  "format": "mcustudio-vendor-sources/1",
  "revision": 1,
  "sources": [
    {
      "id": "puya-official",
      "kind": "https",
      "location": "https://github.com/<owner>/chip-knowledge-puya",
      "label": "普冉官方",
      "enabled": true
    },
    {
      "id": "puya-local",
      "kind": "directory",
      "location": "<本地厂商仓>\\build\\release\\puya-studio-assets",
      "label": "普冉本地开发",
      "enabled": true
    }
  ]
}
```

只支持 `https` 和 `directory` 两种 kind，不增加 loopback 源类型。同一厂商允许多个源；UI 按厂商合并显示，但保留每个源的状态。`id` 由主进程生成，`revision` 用于并发更新检查，源数组顺序用于同名条目优先级。

## 5. 内置厂商索引

`apps/desktop/resources/vendor-index.json` 默认发布空数组，不携带占位地址：

```json
{
  "format": "mcustudio-vendor-index/1",
  "updatedAt": "2026-12-09T00:00:00.000Z",
  "vendors": []
}
```

普冉仓有了真实公开地址后再填入 `vendor`、`name`、`repository` 和可选的 `catalog`。索引只用于建议添加，不参与运行时信任判断。

## 6. 版本、修订与选择

- `version` 是用户可见的发布版本；同一发布版本的内容更新使用 SemVer build metadata 追加内部修订，例如 `0.1.42+1`、`0.1.42+2`。UI 只显示 `0.1.42`，不把 `+N` 作为用户选择项。
- 知识包版本：`module.json.skill.version` 必须等于 `data/manifest.json.version`，两者是一条独立版本线。模板版本：`template.json.version` 独立维护，不要求与知识包版本相等。`pack-studio-assets` 分别校验两组，不跨组比较。
- 首次发布使用基础版本（内部修订 0），不运行 `assets:rev`：先 `assets:pack`，再 `publish-release --allow-new` 创建仓库根 `vendor-catalog.json`；之后的修订才运行 `assets:rev`。
- `assets:rev --series <series>` 和 `assets:rev --template` 互斥；同时传入时明确失败，要求分开执行并分别返回回执。
- `version` 语法为 `<base>` 或 `<base>+<N>`；`N` 必须是正整数，不允许 `+0`、`+01`、`+2+3`、`+beta`。没有后缀时按内部修订 `0` 处理；显式写 `+0` 仍拒绝。
- `version` 完整字符串仍是存储和工程锁的精确身份；同一个完整版本的归档和指纹不可替换。同一基础版本的新内容必须生成新的 `+N`，历史条目保留，旧工程锁仍可解析。
- 不兼容变更（目录结构、查询契约、SDK 版本、模板支持组合）必须提升基础版本，例如 `0.1.42` → `0.1.43`。
- `baseVersion` 取 `version` 第一个 `+` 前的内容；排序按 `baseVersion` 的数字段和 `N` 的数字值比较，不使用 `localeCompare` 字典序。
- 列表按 `assetId + baseVersion` 归并，默认只显示最高的 `+N`，并提供“历史修订/历史版本”展开；已安装旧修订显示“可更新”，不默认生成多条并列选项。
- Release Tag 使用 `assets-v<base>-r<N>`，不把 `+` 放进 Tag；归档文件名可以带 `+`，URL 中由 `encodeURIComponent` 编码为 `%2B`。

| version | baseVersion | N | Tag | 归档文件名示例 |
| --- | --- | --- | --- | --- |
| `0.1.42` | `0.1.42` | 0 | `assets-v0.1.42-r0` | `puya.py32f072e-0.1.42.7z` |
| `0.1.42+2` | `0.1.42` | 2 | `assets-v0.1.42-r2` | `puya.py32f072e-0.1.42%2B2.7z` |
| `0.2.10` | `0.2.10` | 0 | `assets-v0.2.10-r0` | `puya-0.2.10.7z` |

## 7. 累积目录与发布责任

| 步骤 | 责任方 | 产物 |
| --- | --- | --- |
| 当前版本打包 | `pack-studio-assets.mjs` | `build/release/puya-studio-assets/vendor-catalog.json`，只含本次构建条目和相对归档路径 |
| 目录合并 | `publish-release.mjs`，唯一合并责任方 | 读取仓库根 `vendor-catalog.json` 作为 `--previous-catalog` 默认值，合并当前条目 |
| 归档上传 | `publish-release.mjs` 的平台适配器 | Release 归档；平台返回的 `browser_download_url` 写入最终目录 |
| 发布目录更新 | 发布脚本或 CI 提交 | 仓库根 `vendor-catalog.json`，是公开源唯一权威副本 |

- 同完整版本、同 `contentFingerprint` 和同归档 SHA-256：幂等重试成功，不重复添加。
- 同完整版本、不同内容指纹或归档 SHA-256：拒绝发布，要求提升 `+N` 或基础版本。
- 上传中断后重跑：先核对已上传资产的大小和 SHA-256，匹配则复用；不匹配则拒绝覆盖。
- 旧版本条目和归档不自动删除；如需下架，只能从目录移除条目，归档资产保留以便旧工程恢复。
- 仓库根目录不存在时首次发布必须显式传 `--allow-new`；旧目录损坏或缺少必需条目时拒绝发布。
- `--dry-run` 没有合法 `--release-base-url` 时拒绝写目录，避免生成不可用 URL。

## 8. 多源同名条目

- 同 `kind + assetId + version + contentFingerprint` 在不同源出现时合并为一行，记录 `sourceIds[]`，不重复显示。
- 同一 `assetId + version` 不同内容指纹时分行显示来源和“版本内容冲突”，要求用户明确选择，不自动合并。
- 下载源优先级：用户当前选择的源 > 本地目录源 > 源配置数组顺序中的第一个启用源。
- 新建工程使用当前厂商 Tab 选中的条目；旧工程锁按 `skillId + version + contentFingerprint` 在所有启用源中精确匹配。

## 9. 错误报告

目录和本地源错误以来源级错误返回，至少包含 `sourceId`、错误码和可定位字段：

```ts
interface VendorSourceProblem {
  readonly code: 'format' | 'vendor_identity' | 'entry_invalid' | 'version_conflict' | 'archive_invalid' | 'source_unavailable'
  readonly message: string
  readonly sourceId: string
  readonly entryIndex?: number
  readonly assetId?: string
}
```

错误码映射：外层格式或必填字段错误为 `format`；`entries[].vendor` 与 `vendor.id` 不一致为 `vendor_identity`；单条字段缺失或非法为 `entry_invalid`；同版本冲突为 `version_conflict`；归档 URL、大小或 SHA-256 不符为 `archive_invalid`；网络、文件或权限失败为 `source_unavailable`。
