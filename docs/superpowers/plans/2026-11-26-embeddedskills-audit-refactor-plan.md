# Embedded Skills 审计与重构实施计划

> 本计划把 2026-11-26 的 Skill 审计结论落到具体文件、顺序和验证。目标不是把 23 个 Skill 拆成更多 Skill，而是先修运行时耦合，再把 `embedded-product-workflow` 收成一个薄索引。

## 1. 决策

- 保留 23 个 embeddedskills，不新增独立薄路由，不拆 4 个阶段 Skill。
- `embedded-product-workflow` 保留为唯一产品流程入口，正文压到 80–100 行 / 3–4k 字符（约 2k tokens），六个阶段方法继续放在 `references/`。
- `workflow` 继续只负责已知构建、烧录、调试目标的工具编排；能力 Skill 继续负责具体命令、探针、总线和分析工具。
- 先做只读审计和运行时修复，再做正文瘦身；frontmatter 迁移和可选压缩放在后面，避免和内容改动混在一起。

选择单 hub 而不是“薄路由 + 4 阶段”的原因：

| 维度 | 单 hub + 6 references | 薄路由 + 4 阶段 |
|---|---|---|
| Skill 总数 | 23，不变 | 27–28 |
| 32k catalog | 不新增条目 | 新增 5 条 description，接近或超过 8KB 预算 |
| 路由层数 | 1 层：产品请求 → hub → reference | 2 层：router → stage；stage 与 capability 竞争 |
| 共享模板 | 同一目录，`read_skill` 可直接读 | 跨 Skill 目录，`read_skill` 拒绝 `..`，只能复制 |
| 跨阶段规则 | hub 一处持有 | 4 份重复，或依赖 router 而被绕过 |
| `decomposition` | 保留为独立 reference | 没有自然归属 |
| 变更面 | 1 个 `SKILL.md` + 少量 refs | 5 个新 Skill + 14 个文件迁移 + 文档/测试/来源清单 |

## 2. 阶段 0 基线

基线采集于 2026-11-26 阶段 0 工作树；未提交修改不纳入本计划，审计脚本每次按实时内容重跑。

| 指标 | 实测 |
|---|---|
| Skill 数 | 23 |
| `SKILL.md` 总量 | 124.5KB |
| description 平均 / 最大 | 396.3 / 693（`openocd`） |
| 顶层 `keywords` | 23/23 |
| 顶层 `argument-hint` | 11/23 |
| 超过 500 行 | 0（最长 `openocd` 353 行） |
| 128k 上下文 catalog | 23 条 / 9,653 bytes / 0 省略 |
| 32k 上下文 catalog | 13 条 / 6,396 bytes / 10 省略（含 hub） |

审计脚本按运行时传入 `skillCatalogPriorityPaths` 计算 catalog；32k 下 hub 本身被省略，128k 下 23 条全部保留。这是阶段 2 需要解决的第一个预算问题。

阶段 0 `searchSkillCatalog` 的代表性失败：

| 查询 | 当前结果 | 问题 |
|---|---|---|
| `我想做一个带屏幕和报警的采集设备` | `logic-analyzer` | 被“采集”泛关键词抢走 |
| `下一步做什么` | 空 | 没有产品流程入口 |
| `以太网` | 空 | `net` 缺“以太网/Ethernet” |
| `上电` | 空 | 产品阶段缺关键词 |
| `验收` | 空 | 产品阶段缺关键词 |
| `持续串口会话` | `serial, terminal` | 与“持续会话用 terminal”的目标边界相反 |
| `I2C 波形` | `visa, logic-analyzer` | VISA 抢在逻辑分析仪前 |
| `编译并烧录` | `eide, keil, workflow` | 通用编排不在 top-1 |
| `固件调试` | `jlink, workflow, keil` | 同上 |
| `SSH 到板子` | `serial, terminal` | `serial` 主题词仍抢在 `terminal` 前 |

阶段 0 活跃文件中的过期引用：

- `apps/agent-host/src/coding-system-prompt.ts` 仍路由到不存在的 `mcu-peripheral-config`。
- `apps/agent-host/resources/embeddedskills/embedded-product-workflow/SKILL.md` 仍引用 `mcu-project-workflow`、`mcu-peripheral-config`、`mcu-clock-tree`。
- `apps/agent-host/tests/coding-system-prompt.test.ts` 与 `scripts/lib/system-prompt-evaluation-fixture.ts` 仍断言旧路由。

## 3. 目标结构

```text
embeddedskills/
  embedded-product-workflow/       # 唯一产品流程入口
    SKILL.md                       # 80–100 行，3–4k 字符（约 2k tokens）
    references/
      requirements.md
      selection.md
      decomposition.md
      wiring.md
      module-development.md
      integration.md
      case-study-fan.md
      THIRD_PARTY_NOTICES.md
    assets/
      requirements.md
      hardware-selection.md
      decomposition.md
      wiring.md
      verification-record.md
      project-notes.md
  ...22 个能力 Skill 保持独立
```

Hub 的 `SKILL.md` 只保留：

1. 何时使用 / 何时不用 / 交接给哪个能力 Skill。
2. 先看项目现状的 5 个检查。
3. 六阶段选择表，每行指向一个 reference。
4. 选择下一最小目标的 3 个问题。
5. 证据与安全规则。
6. 输出与停止条件。
7. References 列表。

Hub 不复制阶段方法、工具矩阵、命令参数或模板内容。

## 4. 实施阶段

### 阶段 0 — 只读审计与基线

不修改任何 `SKILL.md`。

- 新增 `scripts/audit-skills.ts` 和 `scripts/skills-routing-fixtures.json`。
- 新增 `package.json` 脚本 `skills:audit`。
- 审计覆盖：
  - 目录名、`name`、命名正则、长度、重复名；
  - `description` 非空、长度、前 200 字符主要用途；
  - 规范字段与客户端扩展字段的 profile 差异；
  - `metadata` 的 string→string 类型；
  - `SKILL.md` 行数、字节数、CJK-aware token 估算；
  - 本地链接、引用脚本、跨 Skill 链接；
  - 活跃文件中的过期技能名，历史文档和负向测试 allowlist；
  - 32k / 128k catalog 的条目、字节和被省略技能；
  - 中英文路由 fixtures 的 top-1 / top-3 / empty；
  - 中英文 README 是否列出每个技能；
  - 跨注册表重名；
  - provenance 清单是否覆盖所有文件。
- 输出人类可读表格和 `--json`；`--baseline` 只报告，不因已知问题退出非零。
- 基线产物写到 `.cache/skills-audit/`，不提交生成报告。

### 阶段 1 — 运行时耦合修复

先改代码，再改内容。

- `packages/runtime-pi/src/skills.ts`：`readSkillKeywords` 同时读取顶层 `keywords` 和 `metadata.keywords`，保留顶层 fallback；兼容 `keywords:` 后与键同缩进的 YAML 列表。
- `packages/runtime-pi/tests/skill-catalog.test.ts`：增加顶层、`metadata.keywords`、缺失、CRLF、内联列表和逗号字符串用例；迁移前后路由结果必须一致。
- `apps/agent-host/src/coding-system-prompt.ts`：删除 `mcu-peripheral-config` 路由；改为匹配 `kb-*`，否则直接查询 `mcu_knowledge` 并说明缺口。
- `apps/agent-host/resources/embeddedskills/embedded-product-workflow/SKILL.md`：删除 `mcu-project-workflow`、`mcu-peripheral-config`、`mcu-clock-tree` 引用。
- 同步 `apps/agent-host/tests/coding-system-prompt.test.ts`、`scripts/lib/system-prompt-evaluation-fixture.ts`、`apps/agent-host/tests/coding-knowledge.test.ts`。
- 工作树里已有的系统提示词和 Skill 修改视为既有工作，不回退、不覆盖。

### 阶段 2 — Hub 瘦身

- 重写 `apps/agent-host/resources/embeddedskills/embedded-product-workflow/SKILL.md` 为第 3 节的结构。
- 保留全部 `references/` 和 `assets/` 路径，不移动、不复制、不新增阶段 Skill。
- description 保持英文，控制在 350–450 字符；中文触发词放 `metadata.keywords`，内容为逗号分隔字符串。
- description 边界固定为：产品阶段/下一步/多阶段请求使用本 Skill；已知构建、烧录、调试、串口任务使用对应能力 Skill；单点任务不使用本 Skill。
- 更新断言 hub 正文的测试；不新增 README 技能条目。
- 32k 基线已证明 hub 被省略；优先缩短 hub description 和长尾 description，仍不够时只把 hub 加入 `skillCatalogPriorityPaths`，不把全部阶段词加入。
- 逐项核对旧 `SKILL.md` 的引用和模板仍有唯一归属，确保没有内容丢失。
- 知识库条目区分会话能力：`mcu_knowledge` 未注册时不要求调用它，改为从工程资料、原理图、源码和实测取证，无法确认时写“未知”。

### 阶段 3 — 路由修复

- `packages/runtime-pi/src/skill-catalog.ts`：把“串口”主题词从无条件 `serial` 改为上下文判定；“保持/交互/attach/会话”才目标 `terminal`，单纯“持续抓日志”仍用 `serial`。
- 显式工具名优先于泛主题词：`OpenOCD`、`J-Link`、`pyOCD`、`probe-rs`、`示波器`、`逻辑分析仪` 等由用户明确指定时，不被 CMSIS-DAP / 波形等邻近主题覆盖。
- `logic-analyzer`：去掉裸“采集”，改为“信号采集、数字通道、协议解码、I2C 解码”等具体词。
- `net`：补“以太网、Ethernet、网络抓包”。
- `embedded-product-workflow`：补“下一步、从哪开始、产品定义、多模块、联调、验收、上电”等阶段入口词。
- `serial` 与 `terminal` 的正文明确边界：一次性扫描/监控/发送/日志/设备 Shell 用 `serial`；持续交互会话、SSH、本地进程和显式串口会话用 `terminal`。
- 路由 fixtures 至少覆盖：
  - 产品阶段：需求、选型、接线/上电、单模块、联调、下一步；
  - 串口：一次性日志、持续会话、串口 Shell、SSH；
  - 总线：CAN、以太网、I2C 波形、示波器波形；
  - 工具链：Keil、CMake/GCC、IAR、Makefile、PlatformIO、ESP-IDF、EIDE；
  - 探针：J-Link、OpenOCD、pyOCD、probe-rs；
  - 相邻意图：OpenOCD+CMSIS-DAP、J-Link+CMSIS-DAP、持续串口日志、示波器 I2C 波形、CSS 动画不误触。
  - 负向：普通 JavaScript、`quartz crystal`、`串行执行` 不命中嵌入式 Skill。
- 断言规则：无歧义用 top-1，多技能协作用 top-3 contains，负向为空；中英文各一组；完整 catalog 和 32k 省略场景都要跑。

### 阶段 4 — Frontmatter profile 与迁移

- 审计脚本通过 `--profile core|claude|pi|app` 区分四个 profile；默认 `app`，`--strict` 等价于 `core`。frontmatter 使用真实 YAML 解析，重复键、未闭合引号、非法 metadata 类型必须进入门禁。
- 先迁移 `keywords` 到 `metadata.keywords`（逗号分隔字符串），再处理 `argument-hint`。
- `argument-hint` 是 Claude Code 文档字段：Claude Code 一等目标时保留顶层或生成 Claude overlay；不为了通过严格校验器把它藏进 `metadata` 后失去自动补全。
- `license`、`compatibility` 只在有实际分发需求时添加，不批量补。
- 不把 `allowed-tools` 当作权限边界；当前宿主的权限模型不由 Skill 字段授权。

### 阶段 5 — 可选压缩（当前关闭）

当前 catalog、路由和正文 token 稳定；本阶段不执行，保留为后续优化，不作为本计划完成条件。若未来指标触发，再按以下顺序执行。

- `serial` 的 mux 段移到 `references/mux.md`，正文保留一行指针。
- `openocd`、`jlink` 的命令示例移到 `references/commands.md`，正文保留子命令表、配置要点、安全规则和停止条件。
- `eide`、`gcc`、`net`、`can` 优先缩短 description 的长尾触发词，把关键词移到 `metadata.keywords`；正文不强制压缩。
- 任何移动都更新本地链接、来源清单和哈希。

### 阶段 6 — 验证与来源清单

- 更新 `scripts/embeddedskills-files.json`：所有改动文件的 SHA-256、移动文件的新路径和 `origin`。
- 更新 `vendor-provenance.json` 的 `EMBEDDEDSKILLS-002` 变更摘要，运行 `pnpm vendor:render`。
- 根 CI 增加 `pnpm skills:audit`。
- embeddedskills CI job 增加 `python -B apps/agent-host/resources/embeddedskills/.github/maintenance/repo_checks.py`。
- 运行检查矩阵。

## 5. 文件地图

| 文件 | 变更 |
|---|---|
| `scripts/audit-skills.ts` | 新增只读审计 |
| `scripts/skills-routing-fixtures.json` | 新增中英文路由夹具 |
| `package.json` | 新增 `skills:audit` |
| `packages/runtime-pi/src/skills.ts` | `metadata.keywords` 支持 |
| `packages/runtime-pi/src/skill-catalog.ts` | 串口上下文路由 |
| `apps/agent-host/src/coding-system-prompt.ts` | 删除过期知识路由 |
| `apps/agent-host/resources/embeddedskills/embedded-product-workflow/SKILL.md` | 瘦身为 hub |
| `apps/agent-host/resources/embeddedskills/logic-analyzer/SKILL.md` | 去掉泛关键词 |
| `apps/agent-host/resources/embeddedskills/net/SKILL.md` | 补以太网关键词 |
| `apps/agent-host/resources/embeddedskills/serial/SKILL.md` | 明确一次性串口边界 |
| `apps/agent-host/resources/embeddedskills/terminal/SKILL.md` | 明确持续会话边界 |
| `packages/runtime-pi/tests/skill-catalog.test.ts` | 路由与 keywords 回归 |
| `apps/agent-host/tests/embedded-skills.test.ts` | hub 正文与技能目录断言 |
| `apps/agent-host/tests/coding-system-prompt.test.ts` | 知识路由断言 |
| `scripts/lib/system-prompt-evaluation-fixture.ts` | 评估夹具 |
| `scripts/embeddedskills-files.json` | 来源哈希清单 |
| `vendor-provenance.json` / `vendor-provenance.md` | 来源摘要 |
| `.github/workflows/ci.yml` | audit 与 repo_checks |

## 6. 验收标准

- 0 个 core 规范违规；Claude/Pi 扩展字段按 profile 声明。
- 所有 description 不超过 1024 字符；主要用途在前 200 字符；有明确 handoff 或边界，但不强制“Do not use”句式。
- 所有 `SKILL.md` 不超过 500 行；超过 400 行警告；超过 5k tokens 警告；超过 8k tokens 错误。
- `embedded-product-workflow/SKILL.md` 不超过 100 行 / 4k Unicode 字符（中文按字符计，不按 UTF-8 字节；约 2k tokens），且不再包含阶段方法正文、命令矩阵或模板。UTF-8 字节仅作 catalog 预算参考，不作为通过条件。
- 路由 fixtures 全部通过：无歧义 top-1，多技能 top-3，负向为空；中英文和 32k/128k 场景都覆盖。
- 128k 下产品流程 hub 与 `workflow` 不被省略；32k 下被省略的技能可由 `skill_search` 找回。
- 活跃文件中 0 个过期技能引用；历史文档和负向测试有明确 allowlist。
- Hub 瘦身不丢失任何旧 reference/asset；所有本地链接可解析。
- `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm test:skills`、`pnpm skills:audit`、`pnpm verify:vendor`、`pnpm verify:docs` 通过。

## 7. 风险与回滚

- **`metadata.keywords` 迁移打断检索**：先改解析器和 parity 测试，再改 Skill 文件；迁移期保留顶层 fallback。
- **Hub 仍然过宽**：description 只保留产品阶段/下一步/多阶段；单点任务明确交给能力 Skill；用 fixtures 验证。
- **32k catalog 省略 hub**：先测；需要时只把 hub 加入 `skillCatalogPriorityPaths`，不把全部阶段词加入。
- **工作树已有未提交修改**：审计按实时内容运行；不回退、不覆盖其他人的 Skill 或系统提示词改动。
- **全量测试 flaky**：`coding-workspace` / `coding-revert-safety` 的间歇失败单独记录于 [2026-11-26 Git 状态测试观察](../../research/2026-11-26-git-status-flaky.md)；不把单次失败归因 Skill。
- **4 阶段方案回退**：如果后续真实数据证明某个阶段高频独立使用，再将该 reference 提升为独立 Skill；单 hub 是可逆的起点，不是永久约束。
