# 知识库 Skill 切换实施计划（用户级内容库 + 工程锁）

> 版本选择约定已更新。当前实现以[工程锁与轮次版本](../../subsystems/knowledge-skills.md#工程锁与轮次版本)为准。工程在下一轮派发时重新读取绑定，同一会话可在下一轮采用新版本，历史快照只用于取证。

- 状态：实施中（`0.1.1` 通过真实 ZIP 导入、随包审阅查询和来源读取测试；`0.1.0` 已通过 CDP 页面锁定/授权；真实模型已覆盖 pins、GPIO、RCC、NVIC、DMA、SPI；原生导入对话框、安装包验收待完成）
- 日期：2026-11-29
- 范围：项目知识库 Skill 的用户级内容库、`mcustudio.json` 工程锁、会话快照、`knowledge_query`、手册/SDK 取证、同版新旧切换
- 不在本次：远端下载、多主 Agent、知识库编辑/纠错 UI、系列模式下脱离工程查询、任意第三方脚本的 OS 隔离
- 切换方式：同一 release 完成；新链路先通过真实 ZIP 验收，旧链不在发布包保留

## 1. 决策记录

| 决策 | 结论 |
|---|---|
| 内容位置 | 用户级内容库 `<MCU_PREFERENCE_DIR>/knowledge/skills/<skill_id>/<version>/`，不再把完整内容放进工程 `.agent/` |
| 工程锁 | 写 `mcustudio.json` 的 `knowledgeSkills[]`，固定 `skillId + version + contentFingerprint`；可随 Git 移植 |
| 目标与锁 | `hardware.part` / `knowledgeTargets[]` 描述要查什么；`knowledgeSkills[]` 固定用户选中的内容；两者不混用 |
| 授权 | 项目文件不能授权。读取文档与执行 `query.cjs` 分开授权；执行还必须有本机受信审阅记录 |
| 会话时点 | 已开始的会话永久使用原快照；切版本或料号后新开会话。Host 启动预建的空白会话在用户领取时按当前工程锁初始化 |
| 目标校验 | 工程模式要求 `device` 等于会话快照料号、封装等于快照封装；`device ∈ target.parts` 只用于证明包支持该料号 |
| 取证 | 新增 `knowledge_source_search` / `knowledge_source_read`，同时服务手册 `chunks.jsonl` 和受管 SDK 原包；`page` 仅在已核对映射时返回 |
| 时钟 | 由设计仓修 `query.cjs`：`ppre` 和 `adcDiv` 用实际分频倍数，缺输入 `missing_input`，非法 `invalid_value`；只查路径可 `ok` 且不返回 `frequencyHz` |
| 旧链 | `mcu_knowledge`、`mcu_reference`、`mcu_peripheral_edit`、`KnowledgeRuntime`、`knowledge-assets`、Python 执行器同版移除 |
| 旧回执 | 已保存的旧工具回执只读可看，不重新执行；原件浏览、受控外设写入、旧查询重放明确停止交付 |
| 分发 | 设计仓产出 ZIP + SHA-256 + catalog；`build/` 保持忽略；厂商资料 `local_only` 显式进入清单和安装确认 |

## 2. 当前阻断项

| 问题 | 处置 |
|---|---|
| 新 Skill 与桌面查询是两条链：Skill 可出现在 Pi 目录，但会话仍注册 `mcu_knowledge` / `mcu_reference`，提示词也指向旧查询 | 新链路用 `knowledge_query`，旧工具同版移除 |
| 构建产物与自动匹配契约不一致：三段式 ID、`target.devices`、动作列表 `capabilities`；Harness 按 `target.parts` 匹配完整料号 | 统一 `kb-mcu-puya-py32f072e`，`target = {kind,vendor,series,parts}`，`capabilities` 用 IP 覆盖列表；用真实产物做消费者契约测试 |
| 现有安装复用分支会重新授权从工程目录读出的 `SKILL.md` | 删除 `.agent` 自动安装与自动授权；安装只从用户显式选择的目录/ZIP 进入用户库，完整校验后写 registry |
| `query.cjs` 的 `getRcc` 直接回显 `pclkHz`，ADC/TIM 派生时钟错误 | 设计仓按 `clock.json` 计算；替换现有 ADC `frequencyHz === 8000000` 断言，补 `/4 → 2 MHz`、TIM 倍频、缺输入与非法输入 |
| 没有发布 ZIP 或 catalog，`build/` 被忽略 | 设计仓加 `knowledge:pack`，产出 `ZIP + SHA-256 + catalog.json` |
| Host 只在 `.agent` 已存在时保存路径，首次安装后可能要重启才能发现 | 新模型不缓存 `.agent`；会话创建时读工程锁并在用户库解析；首次安装 → pin → 新会话可见 |
| `chunks.jsonl` 超 `read_skill` 上限，且现有 1,758 条记录没有页码字段 | 用 `knowledge_source_search/read` 流式检索与分页；`page` 可选 |
| 删除 `mcu_peripheral_edit` 是可见功能收缩 | 作为停止交付能力写入产品基线；旧回执只读展示；不把删除描述成清理死代码 |

## 3. 目标结构

```text
<MCU_PREFERENCE_DIR>/knowledge/
  skills/<skill_id>/<version>/
    manifest.json
    SKILL.md
    query.cjs
    references/knowledge/
    references/sources/{chunks.jsonl,originals/,sdk/}
  registry.json          # 本机安装、指纹、许可、执行授权
  references.json        # 已登记工程、会话快照、引用
  .staging/
  .removing/

<project>/mcustudio.json
  hardware.part / packageName
  knowledgeTargets[]
  knowledgeSkills[]      # 工程锁
```

- 工程只保存锁，用户库跨工程复用内容；`.agent` 不再是运行时安装位置。
- 同一 `skill_id` 的多个版本可并存；会话只暴露快照选中的版本目录，不把用户库根目录整体交给 Pi。
- 执行授权和受信审阅记录都在工程外；项目文件不能授权。

## 4. 数据契约

### 4.1 工程锁

```json
{
  "schemaVersion": 1,
  "knowledgeSkills": [
    {
      "skillId": "kb-mcu-puya-py32f072e",
      "version": "0.1.0",
      "contentFingerprint": "sha256:..."
    }
  ]
}
```

- 写入复用 `project-config.ts` 的严格读取、变更检测、临时文件、`fsync`、`rename`；新增 `knowledgeSkills` 校验，保留未知字段。
- 同一 `skillId` 只允许一条；缺字段、重复、非法指纹按 `knowledge_lock_invalid` 失败关闭。
- 删除 `desktop:project-details-save` 后的 `syncKnowledgeSkills`；安装/绑定不再由保存料号触发。

### 4.2 用户库 registry

```json
{
  "format": "mcu-knowledge-registry/0.1",
  "revision": 3,
  "skills": [
    {
      "skillId": "kb-mcu-puya-py32f072e",
      "version": "0.1.0",
      "contentFingerprint": "sha256:...",
      "manifestSha256": "...",
      "querySha256": "...",
      "treeFingerprint": "...",
      "integrity": "protected",
      "installedAt": "...",
      "source": "local-directory-or-zip",
      "license": "...",
      "distribution": "local_only",
      "authorization": { "documents": true, "execute": false }
    }
  ],
  "removing": []
}
```

- `revision` 单调递增；撤权、安装、卸载都递增。
- `authorization.execute` 只表示用户同意运行该指纹；还必须命中受信审阅记录。
- `removing` 记录卸载事务，供重启恢复。

### 4.3 会话快照

```json
{
  "format": "mcu-knowledge-snapshot/0.1",
  "capturedAt": "...",
  "part": "PY32F072C1BT7-E",
  "packageName": "LQFP48",
  "targets": [{ "domain": "mcu", "vendor": "puya", "subject": "py32f072e" }],
  "skills": [{ "skillId": "kb-mcu-puya-py32f072e", "version": "0.1.0", "contentFingerprint": "sha256:..." }]
}
```

- 显式新会话：创建时捕获。
- Host 启动预建的空白会话：用户领取时捕获；领取前不固定。领取定义为该空白会话首次被用户选中并提交首轮请求；领取前切版本或料号不产生快照。
- 恢复：读持久化快照；缺失时视为未绑定，不静默采用当前工程锁。
- 分支：复制源会话快照。
- 已开始会话不因切版本/料号而改变；变更后新开会话。

### 4.4 包清单与产物

- `skill_id` 统一四段式 `kb-mcu-puya-py32f072e`；`target` 为 `{kind,vendor,series,parts}`；`capabilities` 为有覆盖的 IP 列表，具体模式读 `coverage.json`。
- 新增 `sources[]`、`license`、`distribution`、`query.binding`；`queryReviewed` 只用于展示，不作为执行依据。
- `sources[]` 记录 `source_id/kind/version/sha256/path/license/distribution`；`local_only` 不得静默再分发。
- 包内增加 `references/knowledge/evidence-map.json`，把选定事实键映射到已有 `chunk_id`/`section_slug` 或 SDK `path:line`，不新建第二份资料索引；`query.cjs` 对已映射事实返回 `evidence_refs`，未映射事实返回 `evidence_status:'missing'`，不得伪造。
- catalog 至少包含 identity、version、target、capabilities、license/distribution、archive、sha256、bytes、`queryReviewed`。
- `knowledge:pack` 输出 `<skill_id>-<version>.zip`、`.zip.sha256`、`catalog.json`；ZIP 根目录为 `<skill_id>/`。

### 4.5 受信审阅与执行授权

- 应用只读资源维护受信审阅记录：`{contentFingerprint, querySha256, reviewedAt, reviewer, scope}`；载体是安装目录的只读 `resources/knowledge-reviews.json`，随安装包发布并在构建时校验哈希，不读项目目录。
- 执行条件 = 受信审阅命中完整包指纹与 `query.cjs` 哈希 + registry 中该指纹的用户执行授权。
- 执行身份是当前用户；`query.cjs` 仍有该账户的文件与网络能力。首版不提供 OS 隔离，只执行受信审阅且用户授权的包；未知包保持文档只读。
- 目录或 ZIP 自带的 `queryReviewed` 只能显示；不能凭它执行。
- 未知包默认只授权文档；要执行必须进入后续受信审阅或签名审阅渠道，不能在项目里自证。

## 5. 生命周期

### 5.1 安装

1. 用户选择本地目录或 ZIP；校验绝对路径、ZIP 路径穿越、符号链接、文件数、大小上限。
2. 读取 manifest，校验 `target/capabilities/sources/query.binding/files`；全树哈希。
3. 展示 identity、version、指纹、target、coverage、license、distribution、ZIP SHA、`query.cjs` SHA、`local_only` 提示。
4. 用户确认安装；复制到 `.staging`，再次全树校验，再原子改名为 `skills/<skill_id>/<version>`。
5. 写入 registry；同一版本同指纹复用前也要全树校验；同版本异指纹拒绝 `skill_fingerprint_mismatch`。
6. 执行授权单独确认；不默认勾选。
7. 执行完整性由 Host 构造的已验证内存包保证：每次执行前读取 `query.cjs` 与 `references/knowledge/`，按 manifest 逐文件核对大小和 SHA-256，再把内存内容交给子进程的虚拟只读文件系统。校验后替换磁盘文件不会进入本次查询；再次构造会因哈希不符失败。目录 ACL 不是首版执行条件；`integrity: docs-only` 表示安装目录未建立 OS 写保护，文档读取由 source 工具逐文件复核。

### 5.2 领取、恢复、分支、新会话

- 空白会话领取时按当前工程锁捕获快照；创建/恢复/分支按 4.3 处理。
- 工程切版本或料号后，新会话使用新锁；旧会话保留旧快照并在界面标注，不提供首版内刷新切换。
- 快照中的版本缺失时，`skillPaths` 不加入该版本；`knowledge_query` 返回 `skill_unavailable`。
- 同一 `skill_id` 只暴露快照选中的版本；同名用户 Skill 不能替代。

### 5.3 查询

- 工具：`knowledge_query({ skill, request })`；模型只传 Skill 名和该 Skill 契约里的请求字段，不传路径。
- 工程模式校验：`device === snapshot.part`；请求带 `package` 时必须等于 `snapshot.packageName`，回执 `package` 必须等于快照封装；`target.parts` 只用于安装/绑定匹配。缺少 `packageName` 时返回 `missing_input`，先登记封装；不得用同系列其他封装继续。
- Host 校验 `request.packageVersion` 存在且与锁版本一致；回执 `packageId/packageVersion/device/package` 与请求、快照一致。
- 执行门禁：只在 `mcu` 预设、`workspace-write` 或 `danger-full-access`、非计划模式、非只读的主会话注册 `knowledge_query`；`standard` 预设和只读子智能体不注册。Host 二次校验预设、权限模式和会话身份，直接 IPC 或伪造调用拒绝。`read_skill`、source 取证沿用只读能力，可在只读/计划模式使用。
- 页面预览：仅从已登记工程 frame、当前活动 MCU 会话具备执行权限、且用户已授权该指纹时启动查询；否则只显示文档/覆盖，不运行 `query.cjs`。
- 执行完整性：查询只在 Host 构造的已验证内存包中执行；`query.cjs` 与 `references/knowledge/` 逐个按 manifest 核对大小和 SHA-256，子进程只拿到虚拟只读文件系统和固定 cwd，不拿到用户库路径。校验后磁盘文件被替换不影响已构造的内存包；再次构造必须重新核对。目录 ACL 不作为首版执行条件；`integrity: docs-only` 只说明安装目录没有 OS 写保护。
- 执行前校验：registry 指纹与受信审阅一致；每次构造内存包都重新核对 `query.cjs` 和实际读取的 knowledge 文件；任何变更返回 `skill_tampered`。
- `read_skill` 由 Pi 的 Skill 准入读取正文；`knowledge_source_search/read` 的每次文件读取都读入缓冲区并按 manifest/来源哈希核对，核对通过才返回；不一致失败。事实证据以 source 工具返回的 chunk 或 SDK 定位为准。
- 查询以受保护的用户库版本目录为 cwd；不从未校验的项目目录执行。
- 执行：Electron-as-Node、固定 cwd、无 shell、最小环境变量、超时、输出上限、失败终止进程树。
- 回执外层 `status` 只做协议校验；`not_covered`、`missing_input` 等内层状态原样保留，不转工具错误。

### 5.4 取证

- `knowledge_source_search({skill, scope:'manual'|'sdk'|'all', query, limit})`：手册流式扫描 `chunks.jsonl`；SDK 扫描受管原包文本，不建第二份索引。
- `knowledge_source_read({skill, scope, chunkId|sectionSlug|path, offset, limit})`：分页返回正文；保留 `source_id`、`source_sha256`、`section_slug`、`ordinal`、`title`。
- `page` 为可选字段：只有已核对页码映射时返回；当前 1,758 条记录没有页码，不得伪造。
- `knowledge_query` 对已映射事实返回 `evidence_refs`：按事实键给出 `fact_key/source_id/chunk_id|section_slug|path:line/page?`；`knowledge_source_read` 接受 `evidenceRef`，返回同一章节/片段或 SDK `path:line`；未映射事实标记 `evidence_status:'missing'`，页面与会话都显示缺口。
- SDK 通过 source 工具直接检索受管原包；`readOnlyRoots` 仍只服务命令执行器，不假设 `search_files` / `read_file` 能跨工作区。
- 页面和 Agent 使用同一查询/证据路径；同 pin、同 target 的回执必须一致。项目页查询预览由 Host 用工程锁构造 probe，复用同一执行器，不复制查询逻辑；页面与打开会话的 pin 不同时分别标注。

### 5.5 撤权与在途查询

- 撤执行权递增 registry revision，移除该指纹授权；新调用返回 `knowledge_query_not_authorized`。
- 在途查询带 `{contentFingerprint, authorizationEpoch}`；发布前复核 revision 与授权，失败则终止进程、丢弃未发布结果并返回 `knowledge_query_revoked`。
- 撤文档权后，下一次 `read_skill` / `skill_search` / source 调用失败；不依赖会话重建。
- 旧结果不回填、不静默保留。

### 5.6 卸载与重启恢复

- 引用依据：已登记工程（含离线最后已知）、会话快照、正在运行的查询。
- `references.json` 是引用协调器，不只是缓存：每条带 `opId/status(pending|confirmed)/kind(project|session)/pins`。绑定、会话首次提交、分支先写 pending，再写 `mcustudio.json` 或会话快照，最后 confirm；崩溃后 pending 一律按引用保留，启动时对账（源存在则 confirm，否则保留待用户清理）。
- 工程打开或会话创建时对账 `mcustudio.json` 与快照；发现未登记的锁先补 pending/confirm 引用，再使用，手工或模型改锁不能绕过引用索引。
- 删除会话先删快照再移除引用；崩溃只会多保留，不会少引用。绑定/首次提交/分支/删除/卸载共用同一 registry 锁和协调器。
- 移除流程：持锁收集 confirmed + pending 引用 → 有引用返回清单 → 无引用原子写入 `removing` → 删目录 → 更新 registry；绑定/会话/分支看到 `removing` 失败或重试。
- `removing` 记录 `skillId/version/fingerprint/startedAt`；启动时完成删除；删除失败保留可恢复状态并在界面报告。
- 已登记但离线的工程保留引用，直到用户明确解除登记；从未打开的工程无法枚举，作为验收边界。
- 旧链会话的只读回执不算新内容库引用。

## 6. 时钟与内容修复

- 设计仓 `query.cjs` 的 `getRcc` 按 `clock.json` 计算，不再直接回显 `pclkHz`。
- `ppre` 使用实际分频倍数：`1/2/4/8/16`；`TIM_PCLK = ppre === 1 ? PCLK : PCLK * 2`。
- `adcDiv` 使用 `2/4/6/8`；`ADC = PCLK / adcDiv`。
- 请求频率时缺输入返回 `missing_input`，非法倍数返回 `invalid_value`；只查门控/路径可 `ok` 且省略 `frequencyHz`。
- `resolve` 保留其它资源结果，把时钟缺口留在 `resources.rcc`，不能整包失败。
- 替换现有 ADC `frequencyHz === 8000000` 错误断言；补 `/4 → 2 MHz`、TIM2 `ppre=2 → 16 MHz`、`ppre=1 → 8 MHz`、缺输入、非法输入、仅路径用例。
- `coverage` 仍为 `partial`；时钟修好不等于覆盖升级。
- 设计仓同步更新 `query-contract.md`、`SKILL.md`、`vendor-sources.md` 和 `rcc.md` 的示例。

## 7. 旧链移除与能力边界

- 删除：`mcu_knowledge`、`mcu_reference`、`mcu_peripheral_edit`、`KnowledgeRuntime`、`knowledge-assets`、旧 `KnowledgeBrowser`、工程知识版本卡、Python 执行器与 `MCU_KNOWLEDGE_PACK`。
- 删除：`.agent` 自动安装、`MCU_KNOWLEDGE_SKILL_CATALOG` 自动同步、`installProjectSkill` 复用授权分支。
- 保留：`project-resource-grants.json` 对 AGENTS.md、提示词和普通项目资源的准入；不用于知识执行授权。
- 保留：历史会话中 `mcu_knowledge` / `mcu_reference` / `mcu_peripheral_edit` 回执的只读展示；不重新执行。
- 停止交付：PDF 原件浏览、受控外设写入、旧查询重放。产品基线和发布说明必须列出。
- 旧回执回归用一条含 3–6 个文件 Diff 的 `mcu_peripheral_edit` 历史记录；保留协议对 `fileDiffs` 数量和字段的解码，不因工具注册删除而拒绝历史。
- 删除前审计旧 MCU 工具名在 `mcu-status`、`build-gate`、`desktop-projection` 中的残留。

## 8. 实施顺序

1. **设计仓**：修时钟与 `resolve`；修 `target/capabilities/skill_id`；补 `sources/license/distribution/query.binding` 和验收事实的 `evidence-map.json`；`knowledge:verify` 校验 evidence-map 引用可解析；加 `knowledge:pack` 与真实 ZIP；补消费者契约测试。
2. **Harness 新链路**：用户库 registry、受保护执行根、工程锁、会话快照、执行门禁、引用协调器、`knowledge_query`、`knowledge_source_search/read`、`read_skill` 已验证读取回调、安装/绑定/撤权/卸载、桌面页；登记受信审阅记录并绑定真实 ZIP 指纹。
3. **真实 ZIP 验收**：用设计仓 ZIP 走导入预览、文档/执行授权、工程绑定、新会话发现、查询、证据一跳、取证、卸载。
4. **同版切换**：移除旧入口与 Python 资源；回归旧会话回执只读展示，含 3–6 文件 Diff 的 `mcu_peripheral_edit` 记录；更新产品基线和子系统文档。
5. **安装与恢复**：无系统 Node 的安装包、`removing` 重启恢复、写锁后崩溃/并发绑定、撤权/在途查询、校验后替换文件。

## 9. 验收矩阵

| 用例 | 通过条件 |
|---|---|
| 真实 ZIP 导入 | 预览显示 ZIP SHA、包指纹、target、coverage、license、`local_only`；确认前不改变可用内容 |
| 文档/执行授权 | 普通导入默认只能读；执行授权单独确认；撤销后新调用立即失败 |
| 工程绑定 | `knowledgeSkills[]` 原子写入；同版本异指纹拒绝；项目文件不能授予执行 |
| 新会话发现 | 首次安装并 pin 后新会话可见并查询成功；不重启 Host；旧会话不变 |
| 空白会话领取 | 启动后预建空白会话在首次领取时使用当前锁；领取前不固定旧锁 |
| 恢复与分支 | 旧会话重开仍用原快照；分支复制快照；缺包不换版本 |
| 料号/封装 | `device` 与快照料号一致、封装一致；LQFP48/QFN48 不串用；改料号后新会话生效 |
| 在途撤权 | 撤权后新调用失败；在途结果被丢弃；模型看不到未授权回执 |
| 数据篡改 | 修改 `clock.json`、引脚表、`chunks.jsonl` 或 `query.cjs` 被校验拦截 |
| 校验后替换 | 校验完成、执行前替换脚本/数据：查询使用已构造的内存包，不执行替换内容；再次构造会因哈希不符失败；source 读取只返回已核对内容或失败 |
| 会话权限门禁 | `standard`、只读、计划模式、只读子智能体不注册/不能调用 `knowledge_query`；页面预览无执行权限时只读；直接 IPC 拒绝 |
| 引用写入崩溃 | 写完工程锁或会话快照后崩溃、创建会话与卸载并发：重启按 pending 保留引用，不误删；可完成对账 |
| 缺包/缺授权 | 明确错误，不回退同名 Skill 或其他版本 |
| 卸载保护 | 工程/会话/在途查询阻止卸载；离线工程保留引用；解除登记后可移除 |
| 重启恢复 | `removing` 未清理时重启能完成清理或给出可恢复状态 |
| 手册/SDK 取证 | 1,758 条 chunks 可检索/分页；无页码时不伪造；SDK 原包可直接搜索 |
| 证据一跳 | 同一包/料号，页面与会话从查询结果打开同一 `evidenceRef`；章节/片段/SDK 行号一致；缺来源显示 gap |
| 页面与 Agent | 同 pin、同 target 的生效值、依据、缺口一致；pin 不同时明确标注 |
| 时钟 | ADC `/4 → 2 MHz`；TIM `ppre=2 → 16 MHz`、`ppre=1 → 8 MHz`；缺输入/非法输入/仅路径符合契约 |
| 无系统 Node | 打包环境用 Electron-as-Node 完成查询 |
| 旧链移除 | 工具集和安装包无旧知识查询链；旧会话回执仍只读可看，含 3–6 文件 Diff 的 `mcu_peripheral_edit` 历史可解码 |

## 10. 文档与检查

- Harness 更新：`docs/product.md` 当前范围与停止交付边界、`docs/subsystems/knowledge-skills.md`（替换旧三篇）、`desktop-renderer.md`、`agent-presets.md`、`security.md`、`testing.md`、`development.md`、`architecture.md`、`THIRD_PARTY_NOTICES.md`。
- 设计仓更新：`知识库设计.md`、`产品需求.md`、`总体架构.md`、`query-contract.md`、`SKILL.md`、`vendor-sources.md`、`NOTICE.md`。
- 常规检查：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm verify:docs`；设计仓 `pnpm knowledge:test`、`knowledge:verify`、`knowledge:pack`。
- 桌面 E2E、真实模型、无系统 Node 的安装包运行和硬件结果需用户明确授权后执行；未执行不得写成已通过。

## 11. 风险与未决

- 受信审阅记录首版随应用发布，新 KB 版本要等应用更新才能执行；后续可改为签名审阅文件。
- 用户库执行完整性由“校验后内存包 + 虚拟只读文件系统”保证；目录 ACL 不作为首版条件。该机制阻止校验后磁盘替换进入本次查询，但不承诺抵御修改 Host 进程内存或同账户恶意进程；后者需要独立低权限执行身份或 OS 隔离。
- 执行门禁使页面预览在无活动 MCU 会话或无执行权限时只能显示文档/覆盖；这是有意收紧，不作为缺陷。
- 证据映射首版只覆盖选定验收事实；未映射事实必须显示 gap，不能伪造章节或行号。
- 110 MB/版本仍会占用用户磁盘；PDF/SDK 拆成独立 sources 包留待后续。
- 从未打开的工程无法枚举；卸载后打开会显示缺包，不静默换版本。
- `chunks.jsonl` 没有页码映射；首版只承诺章节/片段定位，页码是可选增强。
- 真实 ZIP 的可复现性依赖设计仓构建输入；消费者契约测试需固定产物指纹。
