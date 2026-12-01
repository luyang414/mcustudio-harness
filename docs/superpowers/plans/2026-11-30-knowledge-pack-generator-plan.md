# 知识库 Skill 模板与工程骨架生成实施计划

- 状态：P0a—P3 已落地；H5 桌面端到端待用户授权
- 日期：2026-11-30
- 设计依据：设计仓 `docs/mcu-studio/knowledge/知识库Skill模板与工程骨架生成设计.md`
- 范围：知识库 Skill 与生成器集成。 [模板发布](2026-11-30-vendor-project-and-knowledge-library-plan.md)
- 不在本次：外设代码生成、`USER CODE`、二次生成/prune、厂商级知识包、Host 的 vendor-level Skill 契约

## 0. 评审结论

保留：系列级知识包、厂商级生成器、生成器随包交付、create-only 骨架、现有 Host 身份和工程锁、五种 IDE 范围。MDK 实际生成与静态验收归 P1；P0a 的 K3 只用共享模型和 MDK 样例验证接口。

P0a 必须先关闭三项：

1. profile 必须足以导出确定的文件计划：每个文件的来源/目标、HAL/LL 最小依赖、按料号选择的参数、IDE 引用基准目录；用 `PY32F072C1BT7-E / LQFP48 / HAL / MDK` 给出一份逐项可核对的 `GenerationModel`，再用另一种封装或库组合验证选择规则。
2. 导入必须先定冲突与持久化规则：同目标深合并、不同目标冲突、目标相关字段清理、来源字段、预览后变更检测和原子写入边界。
3. 生成器必须按命令定义请求/回执：`plan/create` 共享同一份规范化计划；`scan/import/verify` 不被新建请求字段绑架；`clock` 明确是仅记录还是影响生成；`buildCommand` 若供程序执行，必须给出可执行文件、参数和工作目录。

后续阶段放行条件：P0b 先做 G4 脚手架复核；P1 覆盖确认后变化、并发和失败清理；P2 固定成品目录图、包指纹和查询取证；P3 写清读取、授权、确认三步信任边界。

## 1. 已定决策

| 决策 | 结论 |
|---|---|
| 知识包粒度 | 按系列提供，如 `kb-mcu-puya-py32f072e`；`target.kind` 保持 `mcu-series` |
| 生成器粒度 | 每个厂商一份实现；同一份 `project-generate.mjs` 产物复制到该厂商的每个系列包 |
| 生成器归属 | 随系列知识包提供，不单独发布包/Skill；由 `kb-*` SKILL 路由到 `references/project/` |
| 生成器职责 | create-only 骨架；不做外设代码、不做 `USER CODE`、不做二次生成 |
| 骨架布局 | 新建工程统一 `Core/Inc` + `Core/Src`；已有工程不重建、不改分组 |
| IDE | 五种全做：MDK-ARM、IAR、EIDE、Makefile、CMake；静态全量，构建按可用工具链 |
| 驱动拷贝 | 默认 `need`；`all` 可选；`ref` 不在 v1 |
| 时钟 | SDK 模板默认；生成后由 Agent 用 `rcc` 复核 |
| 模板归属 | 系列 C 模板在系列包；IDE 工程文件由适配器生成，不随系列复制 |
| 查询与检查 | 查询运行时保持 Node；`query-contract.md` 单一契约；发布前 `check_pack`、运行时 `query verify`、生成器 `verify` |
| 参考资料 | `guides/` 并入 `data/ips/_shared/`；专项页按需；`project-generation.md` 拆成 `references/project/` 四件套 |
| Host 身份契约 | 不变；不改 `KNOWLEDGE_SKILL_ID`、`target.kind`、工程锁格式 |

## 2. 交付边界

| 层 | 位置 | 交付物 |
|---|---|---|
| 设计仓 | `knowledge/mcu/<vendor>/<subject>/` | 系列知识包：`SKILL.md`、`data/`、`references/`、`project-generate.mjs` |
| 生成器源 | 设计仓 `vendors/<vendor>/project-generate/` | 厂商级引擎源码、fixture、bundle 脚本；不发布 |
| Harness | `apps/agent-host`、`apps/desktop` | `manifest.generator` 读取、生成器调用/确认、`mcustudio.json` 导入与状态展示 |
| Agent | 运行时 | 读 `kb-*` → `references/project/` → 调用包内生成器 → `query verify` |

同一厂商各系列包共用同一 `engineVersion`/入口哈希。

## 3. P0a 契约收敛

### K1 `mcu-project-profile/1`

profile 文件位于知识数据根：源码包 `<pack>/data/project/profiles/<series>.json`，安装包 `<skill>/references/knowledge/project/profiles/<series>.json`。生成器只读这一份；不再读 `mcu-project-profile-sample/1`。

```json
{
  "profileFormat": "mcu-project-profile/1",
  "minEngineVersion": "0.1.0",
  "series": "PY32F072E",
  "vendor": "Puya",
  "legacyProfile": "project/profile.json",
  "sdk": { "version": "1.1.2", "drivers": "Drivers", "system": "<sdk-path>", "cmsisInclude": "<sdk-path>", "deviceInclude": "<sdk-path>", "driverInclude": "<sdk-path>" },
  "parts": {
    "<part>": {
      "package": "LQFP48", "pinCount": 48, "device": "PY32F072ExB", "define": "PY32F072ExB",
      "memory": { "flashBytes": 131072, "ramBytes": 16384 },
      "startup": { "<IDE>": { "source": "<sdk-relative>", "target": "<project-relative>" } },
      "linker": { "<IDE>": { "kind": "sdk", "source": "<sdk-relative>", "target": "<project-relative>" } }
    }
  },
  "libraries": {
    "HAL": { "defines": ["USE_HAL_DRIVER"], "includeDirs": [], "copyTrees": [], "sources": [] },
    "LL": { "defines": ["USE_FULL_LL_DRIVER"], "includeDirs": [], "copyTrees": [], "sources": [] }
  },
  "skeleton": { "templates": "project/templates/PY32F072E", "common": [], "libraries": { "HAL": [], "LL": [] } },
  "ide": { "<IDE>": { "root": "...", "referenceBase": "...", "projectFile": "...", "projectOptions": "...", "groups": [], "buildCommand": { "steps": [] } } },
  "defaults": { "stack": { "minBytes": 1024 }, "heap": { "heapBytes": 512 } }
}
```

工作样例：`PY32F072C1BT7-E` 为 LQFP48/48 脚/`PY32F072ExB`/128 KiB flash/16 KiB RAM；startup 来自 SDK MDK 模板；MDK linker 为生成的 `{{project}}.sct`。HAL 8 个源、LL 6 个源和 3 棵头文件树按 K2 固定。

字段规则：

- `parts` 是料号到参数的唯一选择表；请求的 `part` 必须存在，`package` 必须等于该料号的 `package`。`series` 可省略，由料号反查；多 profile 命中时要求显式 `series`。
- `sdk.*`、`parts.*.startup.source`、`parts.*.linker.source` 相对 `sdkRoot`。
- `skeleton.templates`、`skeleton.*.source` 相对知识数据根（源码 `data/`，安装 `references/knowledge/`）。
- `parts.*.target`、`skeleton.*.target`、`ide.*` 相对 `projectRoot`；`ide.includes` 和 `ide.groups[].files` 相对 `ide.referenceBase`。
- 所有路径是安全相对路径；禁止绝对路径、盘符、`..`、反斜杠和 NUL。
- `legacyProfile` 只做迁移参考，生成器不读；`mcu-project-profile-sample/1` 仍由 V3 导出，P2 迁移完成后从发布包删除，避免同一 profile 两份。
- V3 的 `common_firmware`/`ip_firmware` 只作新 profile 的候选来源；`parts`/`startup`/`linker`/`ide` 由 SDK 实测和知识包补充。

### K2 C 模板与 startup/linker 契约

C 模板文件集固定：

| 文件 | 归属 | 目标 |
|---|---|---|
| `main.h` | 公共 | `Core/Inc/main.h` |
| `it.c` / `it.h` | 公共 | `Core/Src/<serial>_it.c` / `Core/Inc/<serial>_it.h` |
| `main_hal.c` | HAL | `Core/Src/main.c` |
| `hal_msp.c` | HAL | `Core/Src/<serial>_hal_msp.c` |
| `hal_conf.h` | HAL | `Core/Inc/<serial>_hal_conf.h` |
| `main_ll.c` | LL | `Core/Src/main.c` |

- 占位符白名单只有 `{{project}}`、`{{serial}}`、`{{device}}`、`{{vendor}}`；`serial` 是小写系列名（如 `py32f072e`），`device` 是 SDK 器件/宏（如 `PY32F072ExB`）。
- 不做任意模板语言；不生成 `USER CODE`；模板内不写绝对路径、时间戳或构建日志。
- startup 从 SDK 按 IDE 复制：MDK 用 `Templates/.../MDK-ARM/startup_*.s`，IAR 用 `EWARM/startup_*.s`，EIDE/Makefile/CMake 用 `EIDE/startup_*.s`。
- linker：MDK 由 profile 的 `memory` 生成 `.sct`（SDK 模板没有预置 `.sct`，模板工程依赖 `Objects\Project.sct`）；IAR/EIDE/Makefile/CMake 复制 SDK 对应器件的 `.icf`/`.ld`。
- `stackSize`/`heapSize` 不进入占位符白名单，由模型显式 `patch` 参数替换 startup 和 linker 的固定符号；MDK 替换 `Stack_Size`/`Heap_Size`，GCC `.ld` 替换 `_Min_Stack_Size`/`_Min_Heap_Size`，IAR `.icf` 替换 `__ICFEDIT_size_cstack__`/`__ICFEDIT_size_heap__`。
- `need`：HAL 复制 `system` + startup + 8 个核心 HAL 源；LL 复制 `system` + startup + 6 个核心 LL 源；两者都复制 CMSIS/器件/驱动三棵头文件树。`all` 追加 `Drivers`；`Middlewares` 存在时告警/复制。
- `hal_conf.h` 只启用核心 HAL 模块；新外设由 Agent 在已有工程补源/头，不塞回骨架。

### K3 `GenerationModel` 与 IDE 适配器接口

`GenerationModel` 是 `plan` 和 `create` 共享的唯一计划；模型字段：

```json
{
  "modelFormat": "mcu-generation-model/1",
  "profile": { "format": "mcu-project-profile/1", "series": "PY32F072E", "path": "project/profiles/PY32F072E.json" },
  "request": { "part": "PY32F072C1BT7-E", "package": "LQFP48", "library": "HAL", "toolchain": "MDK-ARM", "projectName": "demo", "driverCopy": "need" },
  "target": { "part": "PY32F072C1BT7-E", "package": "LQFP48", "pinCount": 48, "device": "PY32F072ExB", "define": "PY32F072ExB", "memory": {}, "stack": {}, "heap": {} },
  "sdk": { "version": "1.1.2", "layout": {} },
  "ide": { "id": "MDK-ARM", "root": "MDK-ARM", "referenceBase": "MDK-ARM", "projectFile": "MDK-ARM/demo.uvprojx", "buildCommand": { "steps": [] } },
  "defines": ["USE_HAL_DRIVER", "PY32F072ExB"],
  "includes": ["../Core/Inc", "../Drivers/CMSIS/Include"],
  "groups": [{ "name": "Application", "files": ["../Core/Src/main.c"] }],
  "files": [
    { "target": "Core/Src/main.c", "role": "entry", "kind": "file", "source": { "base": "knowledge", "path": "project/templates/PY32F072E/main_hal.c" }, "includeInProject": true, "render": { "mode": "placeholders", "placeholders": ["project", "serial", "device", "vendor"] } },
    { "target": "MDK-ARM/demo.sct", "role": "linker", "kind": "generated", "generator": "mdk-scatter", "includeInProject": false, "params": { "rom": {}, "ram": {} } }
  ],
  "projectDescriptor": { "schemaVersion": 1, "hardware": {}, "project": {} },
  "warnings": [],
  "gaps": []
}
```

- `files[].target` 相对 `projectRoot`；`source.base` 为 `sdk`/`knowledge`；`source.path` 相对对应根；`kind: tree` 表示整棵目录；`kind: generated` 必须有 `generator`。
- `ide.includes` 和 `ide.groups[].files` 相对 `ide.referenceBase`；MDK 的引用形如 `../Core/Inc`、`../Drivers/...`，EIDE/IAR 同理，Makefile/CMake 的基准是工程根。
- `buildCommand.steps[]` 统一为 `{ executable, args, cwd, shell? }`；`cwd` 相对 `projectRoot`。CMake 允许两步（configure + build），MDK/IAR/EIDE/Makefile 各一步。
- 适配器接口：`build(model) -> { files[], buildCommand }`、`verify(model, existingFiles) -> { status, gaps[] }`；适配器只消费模型，不读 profile、不猜路径。
- 第一个样例：`PY32F072C1BT7-E / LQFP48 / HAL / MDK`，`need`，stack 512/heap 256。文件计划应包含 6 个 C 模板、`system_py32f072e.c`、3 棵头文件树、8 个 HAL 源、startup、生成的 `.sct`、`.uvprojx`、`.uvoptx`，共 22 项。
- 第二个样例：`PY32F072K3BU7-E / QFN32 / LL / EIDE`。断言 `main_ll.c`、无 HAL MSP/conf、6 个 LL 源、EIDE startup/linker、`USE_FULL_LL_DRIVER`；料号/封装不匹配失败。

### K4 导入合并、来源与写入边界

同目标（`hardware.part` 和 `hardware.packageName` 都相同）：

- `project` 递归深合并；对象保留未知嵌套字段，数组整体替换；顶层未知字段保留。
- 未提供 `clock` 时保留已有 `clock`，并把无目标标记的旧 `clock` 补上当前 `part`/`packageName`。
- `knowledgeTargets`/`knowledgeSkills` 未提供时保留；它们只属于当前目标。

不同目标：

- 默认 `target_conflict`，不写文件；必须显式 `--on-target-change replace`。
- replace 时只使用 descriptor 的 `project`，不继承旧 `project.peripherals`；旧顶层 `clock`、`knowledgeTargets`、`knowledgeSkills` 不保留，除非 descriptor 显式提供且 `clock` 标记匹配新目标。
- 旧 `clock` 的 `part`/`packageName` 与新目标不一致时拒绝；未标记的 `clock` 在导入时补标，不能留给 Harness 按当前 `hardware` 猜。

来源字段：

- `.mcustudio` 导入：`project.origin = "configurator"`，保留 `project.generator.configuratorFile/configuratorSha256/generatedAt`。
- 裸骨架：`project.origin = "skeleton"`，`project.generator.engineVersion/profile` 记录生成器来源；生成器不写 `mcustudio.json`，由应用合并。

写入：

- 预览返回 `mcustudio.json` 的 SHA-256；写入用 `--expected-sha256`，执行前重新读取并比对，变化返回 `stale_preview`。
- 新文件用临时文件 + 独占发布（`link`/等价机制）；已有文件用临时文件 + 原子替换；失败只清理临时文件，不回退为直接覆盖目标文件。
- Harness 集成复用 `apps/desktop/src/project-config.ts` 的变更检测和原子写入边界，不另写一套写文件逻辑。

验收：嵌套字段保留、目标冲突拒绝、replace 清理旧 clock/知识锁/外设摘要、未标记 clock 补标、预览后配置变化被拒绝、并发创建不覆盖。

### K5 命令请求/回执契约

命令是子命令，不在请求里再写 `mode`；`plan` 与 `create` 共用 `GenerationModel`。

| 命令 | 最小输入 | 副作用 |
|---|---|---|
| `plan` | `contractVersion`、`part`、`package`、`series?`、`sdkRoot`、`sdkVersion`、`library`、`toolchain`、`projectName`、`projectRoot`、`driverCopy?`、`stack?`、`heap?`、`clock?` | 只读；返回模型、文件计划、`projectDescriptor`、`warnings/gaps` |
| `create` | 同 `plan` + `expectedPlanHash` | 只写 `projectRoot`；空目录；写前复核计划哈希/文件变化 |
| `verify` | `contractVersion`、`projectRoot`、可选 `expected`（part/package/toolchain/library/sdkVersion） | 只读；检查骨架/IDE 引用/startup/linker；返回 `buildCommand`，不执行构建 |
| `scan` | `contractVersion`、`projectRoot` | 只读；发现 IDE、源码、include、分组、SDK、已有实例；不要求 `sdkRoot`/`library`/`toolchain`/`projectName` |
| `import` | `contractVersion`、`projectRoot`、可选 `configurator`、`package`、`library`、`outFile`、`write`、`expectedSha256`、`onTargetChange` | 读 `.mcustudio`；仅在 `write` 时合并 `mcustudio.json`；不生成骨架 |

- `clock` 在 v1 只记录，不改变生成代码；响应中返回 `clock` 和 `warnings`，生成后仍由 `rcc` 复核。请求 `clock` 的 `part`/`packageName` 若存在必须匹配目标。
- `buildCommand` 使用 `steps[]` 结构，不使用单字符串；程序执行前由调用方确认可执行文件和参数。
- 状态：`ok`、`invalid_input`、`unsupported`、`not_empty`、`sdk_mismatch`、`missing_template`、`write_failed`、`verify_failed`、`io_error`、`no_configurator`、`import_conflict`、`target_conflict`、`stale_preview`、`plan_mismatch`。
- `plan` 返回 `planHash`（规范化请求 + profile/模型 + 包指纹）；`create` 比对 `expectedPlanHash`，不匹配返回 `plan_mismatch`。

## 4. 工作分解

### P0a 契约（本轮评审）

| ID | 任务 | 验收 |
|---|---|---|
| K1 | `profile.schema.json` + `PY32F072E` 示例 + 校验器 | 示例通过；缺字段/绝对路径/非法 IDE/料号-封装不匹配失败 |
| K2 | C 模板文件集、占位符白名单、startup/linker 规则 | 六个 C 模板角色固定；占位符仅四个；MDK `.sct` 生成、其他 IDE 复制 SDK 链接脚本 |
| K3 | `generation-model.schema.json` + 两个样例 + 适配器接口 | 22 项 MDK/HAL 计划可逐项核对；QFN32/LL/EIDE 选择正确 |
| K4 | 导入合并/来源/写入规则 + 测试 | 同目标嵌套保留；目标冲突；replace 清理；预览后变化拒绝 |
| K5 | 命令输入/回执、`buildCommand.steps`、`planHash` | 每个命令最小输入独立；`scan` 不要求新建字段；`clock` 仅记录 |

### P0b 引擎核心（未放行）

| ID | 任务 | 验收 |
|---|---|---|
| G4 | 先复核现有 `vendors/puya/project-generate/engine/*` | 只保留错误类型、JSON、哈希工具；其余重写/删除有结论 |
| G1 | `contract/context/profile/sdk` | 用 fixture 覆盖实际 SDK 版本依据、料号/封装匹配、链接和 Windows 路径边界、非空目录 |
| G2 | `plan` 只读 | stdout JSON；零写入；非法路径/SDK/模板失败 |
| G3 | 最小 pack + SDK fixture | 不依赖真实 SDK；可重复 |

P0b 额外要求：SDK 预检不能只比较请求里的 `sdkVersion`，必须读取 SDK 实际版本依据；`plan` 对非空目录不能只给 warning；所有读取限制在 SDK 根和知识数据根内。

### P1 生成器

| ID | 任务 | 验收 |
|---|---|---|
| G5 | `create` + 驱动拷贝 + 骨架代码 | 空目录成功；非空 `not_empty`；`need`/`all` 正确 |
| G6 | MDK 适配器 | `.uvprojx`、`.uvoptx`、startup、`.sct`；静态解析通过 |
| G7 | EIDE 适配器 | `.code-workspace`、`.eide/eide.json`、`.vscode/`、startup、`.ld` |
| G8 | Makefile 适配器 | 根 `Makefile`、startup、`.ld`；GCC 构建按可用工具链 |
| G9 | CMake 适配器 | `CMakeLists.txt`、`CMakePresets.json`、`cmake/` |
| G10 | IAR 适配器 | `.eww`、`.ewp`、`.icf`；无 license 只做静态并记 gap |
| G11 | `verify` / `scan` / `import` | 静态检查；只读画像；`.mcustudio` 导入 |

P1 必须覆盖：确认后文件/目录变化、并发创建、失败清理、失败后可重试且不破坏用户文件；生成器不覆盖非空目录。

### P2 知识包与检查

| ID | 任务 | 验收 |
|---|---|---|
| C1 | `SKILL.md` 重写：description、正文 50～70 行、停止条件 | 无可用性/绑定/工具调用说明；无作者检查 |
| C2 | `query-contract.md` 加 `verify`；`query.cjs` 实现 | 通过/缺构建证据/引脚冲突/时钟缺输入/覆盖缺口 |
| C3 | `ips/_shared` 迁移；`manifest.json` 的 `ipGuides` 可选；总说明写骨架 | 无 `guides/`；声明路径存在；无页 IP `resolve` 仍返回参数/资源；短页精简 |
| C4 | `references/project/` 四件套；删 `project-generation.md`；`code-integration.md` 只留接入骨架 | 新建/已有/生成器契约/路由齐全；新建步骤不留在总说明 |
| C5 | `profiles/<series>.json` + `templates/<series>/`；打包复制同一生成器 | 同一厂商各系列包入口哈希一致 |
| C6 | `check_pack`：身份/清单/链接/契约/模板/编码/生成器 | 负向控制失败；EJS 注释英文、UTF-8 |

文档策略：`code-integration.md` 只写接入骨架（查生效参数/资源、找 SDK 入口、接入现有工程、构建验证），新建步骤放 `references/project/`。专项页只写会改变实现决策的内容：USART 模式→HAL 初始化与 IRQ 转发，ADC 校准与看门狗，TIM 实例能力差异与时基计算。SPI/I2C 基础主机轮询省略独立页；SPI 软件 NSS、I2C 本机/从机地址放参数说明，板级上拉放共享指南。参数、引脚、时钟、覆盖和 SDK 例程位置由查询/manifest 提供。

P2 成品目录图固定如下，生成器和查询共用同一知识数据根：

```text
<skill_id>/
  SKILL.md
  manifest.json                 # Host manifest；generator 段
  query.cjs
  project-generate.mjs          # 同一厂商产物
  references/
    knowledge/                  # 查询与生成共用的知识数据
      manifest.json
      project/
        profiles/<series>.json
        templates/<series>/
      devices/ ips/ coverage.json clock.json evidence-map.json
    project/                    # 新建/已有/生成器/路由文档
    sources/                    # SDK/手册证据
```

源码包对应 `data/project/...`，打包时复制到 `references/knowledge/project/...`；不为生成器另建第二份 `data/project/`。`manifest.generator` 记录：

```json
{
  "generator": {
    "runtime": "node",
    "entry": "project-generate.mjs",
    "protocol": "project-generate/1",
    "engineVersion": "0.1.0",
    "entrySha256": "sha256:...",
    "profiles": ["PY32F072E"],
    "data": "references/knowledge"
  }
}
```

- 生成器入口和模板必须在计算包指纹前入包；`files[]` 包含它们。
- 同一厂商各系列包比较 `engineVersion`/`entrySha256`；不一致 `check_pack` 失败。
- 新指纹必须升系列包版本并重新登记查询审阅，即使 `query.cjs` 字节未变。
- 用最终 ZIP 验证旧版仍可读、新版按新指纹运行。

P2 `query verify`：

- 绑定结构化构建证据：工程/目标、源码清单哈希、产物哈希、构建命令/退出码；调用者不能只填 `exitCode`/`artifact` 文本。
- 缺可信证据返回 `incomplete`，不得用文字绕过。
- 多实例请求定义 `selections`、引脚、DMA 通道的实例归属；覆盖跨实例冲突。
- 复用现有 `mcu-evidence.ts` 的工程、目标、源码清单哈希和产物哈希语义。

### P3 Harness 集成

| ID | 任务 | 验收 |
|---|---|---|
| H1 | 读取/展示 `manifest.generator` | 安装预览可见 engineVersion/入口/数据根；未知字段兼容 |
| H2 | 生成器调用与确认 | 用户选空目录、确认工具链、先展示 `plan`；不自动执行 |
| H3 | `mcustudio.json` 导入/状态展示 | 只有 `.mcustudio` 的工程可导入；保留 knowledge/clock |
| H4 | 契约测试 | 旧系列包/旧锁可读；新字段不破坏读取 |
| H5 | 端到端（用户授权后） | 生成的工程可构建；`query verify` 通过 |

P3 信任边界现在写死：

1. 读取 `manifest.generator`：入口、协议、engineVersion、入口哈希、数据根。
2. 审阅并授权该生成器：绑定包指纹和入口哈希；未授权只展示文档，不执行。
3. 确认本次 `create`：绑定包指纹、入口哈希、SDK、目标目录、`planHash`；执行前复核这些值，变化则重新确认。

H5 补完整流程：选已安装系列包 → 生成到空目录 → 应用写 `projectDescriptor` → 用户绑定工程锁 → 在新会话捕获该锁 → 在该会话调用 `query verify`。IPC 还是 Agent `exec_command` 可以留到 P3 决定，但上述三步不能省。

## 5. 验证矩阵

| 检查 | 命令/证据 |
|---|---|
| 设计仓知识包 | `pnpm knowledge:build`、`knowledge:test`、`knowledge:verify`、`knowledge:pack` |
| P0a 契约 | profile/schema 校验、MDK/HAL 22 项模型、QFN32/LL/EIDE 选择、占位符白名单 |
| 导入合并 | 同目标嵌套、目标冲突、replace 清理、clock 补标、预览后变化 |
| 生成器核心 | `node --test vendors/<vendor>/project-generate/tests` |
| 五 IDE 黄金树 | 静态解析 + 文件哈希；构建按 MDK/GCC/CMake/EIDE 可用工具链 |
| 查询 `verify` | 通过、缺构建证据、引脚冲突、时钟缺输入、覆盖缺口 |
| 专项文档 | USART/ADC/TIM 保留短页；SPI/I2C 可无独立页；无页 IP `resolve` 仍返回参数/资源，`guide` 返回 `not_covered` |
| 打包一致性 | 同厂商各系列包 `engineVersion`/`entrySha256` 一致；ZIP 指纹与审阅一致 |
| Harness | `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm verify:docs` |
| 端到端 | 仅在用户明确授权后运行真实生成/构建/桌面冒烟 |

## 6. 风险与未决

- 范围大；按 P0a → P0b → P1 → P2 → P3 串行，不并行开工。
- 生成器调用/权限由桌面确认框承接，读取/授权/确认三步绑定包指纹、入口哈希与 `planHash`。
- 同一生成器在多个系列包重复字节；用同一厂商源 + 入口哈希校验。
- IAR 无 license 时只能静态检查，不得声称构建通过。
- 设计仓和 Harness 都有未提交修改；实施前先确认工作树归属，不覆盖用户改动。
- 现有生成器脚手架和 P0a 契约草稿均未审核，不视为完成；评审后再决定保留或重做。
