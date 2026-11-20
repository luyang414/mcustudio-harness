# 知识资产：受管安装与固定引用

本页定义 `packages/knowledge-assets` 的契约：受管知识资产的预检、暂存、原子发布、可见索引、固定引用解析和受管原件读取。查询语义、执行器进程、工程绑定和 Coding 工具接线不在本包；本包不注册工具、不启动进程，也不依赖 Pi 或 DSH 运行时。

## 受管布局与可见索引

```text
<userData>/knowledge/
  index.json
  hardware/<package-id>/<version>/{manifest.json,system/,peripherals/,evidence.json,NOTICE.md}
  sdk-bindings/<binding-id>/<version>/sdk-binding.json
  rulesets/<ruleset-id>/<version>/ruleset.json
  .staging/<candidate-id>/{stage.json,payload/}
```

`index.json` 是唯一可见性来源：目录存在但没有索引记录时不可见、不可解析。索引保存 `revision`、资产记录和原件登记，单次原子替换（临时文件 `fsync` 后 `rename`）。读取时严格校验格式、身份、文件摘要格式、路径安全和字节合计，任何漂移按 `index_corrupt` 失败关闭，不猜测或修补。

资产记录包含 `{id, version, content_fingerprint}`、格式/结构 profile/查询契约、分发状态、覆盖汇总、分区声明、受管文件白名单、依赖三元组和安装时间。`files` 同时是受管读取的白名单。

## 导入事务

宿主按四步使用：`preflightImport` → 用户确认 → `commitImport` → 可见。

| 阶段 | 行为 |
|---|---|
| 暂存 | 候选复制到受管根内 `.staging/` 的临时目录，校验的是暂存副本，不是可能变化的源目录 |
| 预检 | 返回 `ImportPlan`：`candidate_id`、`plan_digest`、`record`、`issues`、`requires_confirmation`，以及 `install`、`reuse`、`conflict`、`rejected` 动作 |
| 确认 | 宿主把包事实与许可展示给用户后，回传 `{candidate_id, plan_digest, confirmation}`；缺 `confirmed: true` 或确认人/时间即拒绝 |
| 发布 | 再次校验暂存副本后 `rename` 目录到最终位置，最后原子写索引；提交前取消只清理暂存 |

中断窗口与可见结果：

| 中断点 | 保留物 | 重启清理 |
|---|---|---|
| 暂存后、发布前 | 未登记暂存目录 | `recover()` 删除全部暂存 |
| 发布后、索引前 | 已发布目录但未登记 | 无引用时删除；有项目/历史/依赖引用时保留并报告 |
| 索引后、清理前 | 索引记录 + 暂存残留 | 资产可见；`recover()` 只清暂存 |

`cancelImport(candidate_id)` 用于用户取消。索引写入失败时尝试回滚刚发布的目录并在回执中报告 `index_commit_failed`；回滚失败留给 `recover()`。同身份同指纹复用现有记录，复用前做完整字节校验；同身份同版本异指纹返回 `asset_conflict`，不覆盖已发布内容；新版本与旧版本并存，互不替换。

## 预检项

- 实际文件集合必须与清单完全一致：缺失、额外文件、空目录、非普通文件都拒绝。
- 文件摘要按实际字节核对。`files[].bytes` 是可选字段：0.5 的 `AssetFile` 只有 `path`/`sha256`，0.4 样例带 `bytes`；声明时必须是非负安全整数并与实际大小一致，省略时由暂存文件的实际大小推导并写入受管记录、`files[]` 白名单与 `total_bytes`。内容指纹始终按清单原始字段计算，推导 `bytes` 不会改写 `content_fingerprint`。
- 内容指纹按候选期 Python 规范化字节基准重算：`json.dumps(..., ensure_ascii=False, sort_keys=True, indent=2)` 加末尾换行，对象键按 Unicode 码点排序，仅 `package`、`format_version`、`query_contract`、`structure_profile`、`files`、`sections`、`inputs`、`dependencies`、`distribution`、`notice` 参与。
- 清单、`sdk-binding.json` 和 `ruleset.json` 以严格解析读取：重复对象键、`NaN`/`Infinity`、超出安全整数、孤立代理项、BOM、非法 UTF-8 都拒绝。指纹输入中的浮点字面量无法用 IEEE-754 复现，按 `unsupported_number_form` 拒绝。
- 路径必须是以 `/` 分隔的相对路径：拒绝绝对路径、盘符、UNC、父目录段、空段、反斜杠、冒号别名、Windows 保留设备名、尾点/尾空格和大小写冲突。
- 目录树逐级拒绝符号链接与重解析点；候选目录不得位于受管根内。
- 包内只允许 `.json` 与 `.md`；带 shebang 的文件、二进制内容和其他扩展名按 `script_content`、`binary_content`、`unsupported_extension` 拒绝。
- 结构 profile 声明可读的格式版本、查询契约、必需文件、必需分区和证据文件。0.5 profile 在**发布前**用仓库 `packages/knowledge-assets/schema/hardware.schema.json` 的完整 `$defs` 校验 `manifest.json`、`system/core.json`、`peripherals/*/core.json` 和 `evidence.json`，并检查证据、scope、pad、selector、route、clock gate/node 引用；Schema 副本的 SHA-256 固定在 `schema/SOURCE.json`。校验失败产生 `structure_profile_violation`，候选不会进入可见索引。`validateDataFile` 仍保留为早期逐文件钩子；测试夹具可显式 `validateDataSchema: false` 使用最小合成包。
- `ruleset.json` 用 `implementation_registry_ref` 固定执行实现注册表；该三元组只校验形状，不解析为安装依赖，执行器在判定时自行核对。0.5 规则集可省略 `format_version`，由 profile 注册表补齐。
- `evidence.json` 校验来源/证据结构、`source_ref` 引用和可用定位；`sections[].files`、`sections[].source_refs`、`notice` 与 `dependencies` 必须能在包内或已安装记录中解析，依赖缺失或指纹不符按 `dependency_missing`/`dependency_conflict` 拒绝。
- `distribution` 只接受 `distributable` 与 `local_only`；`prohibited`、缺失或与来源授权不一致的声明拒绝。`inputs[].redistribution` 在 0.5 契约中可省略：省略视为没有再分发授权，`local_only` 仍可导入，`distributable` 要求所有来源为 `allowed_with_notice`。

## 固定引用与受管读取

`AssetRef` 是 `{id, version, content_fingerprint}` 三元组。`resolve()` 只按完整三元组匹配已登记记录，不存在或指纹不符返回 `asset_unavailable`，不回退到同 ID 的其他版本。`verify: 'content'` 逐文件复核；`verifyAsset()` 返回逐文件报告。

`KnowledgeRelease` 保存工程和历史固定硬件包、SDK 绑定与规则集三元组，`release_id` 由内容派生；`resolveRelease()` 分开解析三类资产：硬件不可用时整体 `unavailable`，SDK 绑定或规则集不可用时为 `degraded`，硬件仍然可解析和查询。

| 接口 | 契约 |
|---|---|
| `readManagedFile(ref, path)` | 只读记录白名单内的文件，校验链接、大小与摘要；超出读取上限返回 `too_large` |
| `readEvidence(ref, evidence_id)` | 返回证据定位与来源记录；原件未登记或缺失时仍返回定位，只标记 `original` 状态 |
| `registerSourceOriginal` / `readSourceOriginal` | 宿主登记本机原件（绝对路径、非链接、摘要与大小），读取按不透明 `source_id` 分页；默认校验摘要 |
| `recover({references})` | 清理暂存与未登记目录；传入的工程/历史/依赖三元组会保护对应目录 |
| `removeAsset(ref, {references})` | 先更新索引再删目录；被引用或被其他记录依赖时拒绝。宿主必须把工程、历史和目录登记的持久引用传进来；`KnowledgeRuntime.removeAsset` 已统一收集 |

## 夹具与集成入口

`@agent-desktop/knowledge-assets/testing` 提供 `installSyntheticKnowledgeAssets({root, workspace})`：通过同一预检、确认、发布路径装入合成硬件 V1/V2、对应 SDK 绑定、规则集和一份已登记原件，返回固定三元组、两个 `KnowledgeRelease` 与原件的本机路径。合成夹具是刻意最小的结构样例，不是 0.5 Schema 合格包，因此夹具 store 显式 `validateDataSchema: false`；生产 store 默认开启完整校验。`SYNTHETIC_SOURCE_ID`、`SYNTHETIC_EVIDENCE_ID` 是该夹具的来源与证据标识。`buildSyntheticHardwarePackage` 传 `includeBytes: false` 可生成与 0.5 清单一致、不含 `files[].bytes` 的夹具。

集成测试入口为 `packages/knowledge-assets/tests/integration.test.ts`；资产预检、生命周期、解析与证据读取分别见同目录 `preflight.test.ts`、`import-lifecycle.test.ts`、`resolution.test.ts`、`canonical.test.ts`。运行：

```powershell
pnpm exec vitest run packages/knowledge-assets/tests
```

## 限制

- 0.5 的完整 Schema 与引用校验在导入预检执行；0.4 样例 profile 仍只做浅层结构检查，真实数据语义由对应执行器复核。0.5 数据文件可省略 `format_version`，方言文件可以是空对象。
- 暂存、提交、回收、原件登记与卸载共用一把索引锁。`preflightImport` 从扫描、复制到计划生成全程持锁，取消或异常在 `finally` 释放；事务钩子运行在锁内，不得重入同一 store。等待超过 `waitMs`（默认 5 秒）返回 `store_busy`。
- 持有者进程仍存活时，锁不会因文件年龄被抢占，因此长预检不需要心跳也不会让另一个 store 删除正在使用的暂存目录。只有可证明已退出的 pid 会被立即回收；没有可用 pid 的半写锁文件在 `staleMs`（默认 30 秒）后回收。
- pid 复用是残余风险：崩溃进程的 pid 被无关存活进程复用时，等待者会持续收到 `store_busy`。宿主确认没有导入在运行后删除 `.index.lock`，再调用 `recover()` 清理残留暂存。锁窗口可用 `lock: { staleMs, waitMs }` 调整。
- 两个 store 实例并发预检同一候选会被串行化；同内容候选得到相同 `candidate_id`，后一次预检以相同字节替换暂存，先前计划仍可提交。
- 证据原件可用性默认按存在性与大小判断；需要内容级判断时传 `verifyOriginal: 'digest'`。
- 原件物理路径只保存在索引中，读取接口只按 `source_id` 返回字节；`snapshot()` 的原件登记含本机路径，仅限宿主使用，不进入模型参数或 renderer 快照。
- `recover()` 删除未登记目录是安全默认；宿主在冷启动时必须传入项目、历史和依赖的固定引用。
