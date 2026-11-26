# Embedded Skills 主体、脚本与参考文档优化计划

> 本计划在行为评估之前先修资产质量：`SKILL.md` 主体、`scripts/` 和 `references/` 是否按当前 Agent Skill 最佳实践组织。目标是让后续 L2/L3 测到的是“模型是否会用”，而不是“资产本身是否可用”。本计划不新增 Skill，不改变 23 个 Skill 的职责边界。

## 1. 结论

- 需要先做，但不必重写 23 个 Skill。当前结构审计 `0E/0W`、路由 `52/52`，说明目录、frontmatter、链接和检索契约是干净的；问题在**正文信息配比、脚本契约和参考文档组织**。
- 上一轮改动集中在 `embedded-product-workflow` 瘦身和 22 个能力 Skill 的 description/metadata；`scripts/` 和 `references/` 没有进入同一轮优化。审计通过只证明“结构合法”，不证明“内容按最佳实践组织”。
- 评估前先做一次资产硬化，否则 L3 失败无法区分是模型不会用，还是 Skill 把关键判断埋在了命令清单里。
- 优先级：安全与一致性 > 渐进披露 > 描述与 catalog 调优。描述调优必须等 L1 基线之后做，避免用已知例句过拟合。

## 2. 外部最佳实践

| 来源 | 可直接落地的规则 | 本项目对应动作 |
|---|---|---|
| [Anthropic Skill authoring best practices](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices) | 正文只放模型不知道且每次都需要的信息；按任务脆弱度选择自由度；用 reference 渐进披露；正文建议不超过 500 行；reference 一层深；超过 100 行的 reference 加目录；脚本要“解决问题而不是把错误推给模型” | 把命令清单、输出 schema、工具怪癖移到 `references/`；正文保留决策表、安全规则和停止条件；给长 reference 加目录 |
| [Anthropic skill-creator](https://github.com/anthropics/skills/blob/main/skills/skill-creator/SKILL.md) | 用 2–3 条真实口吻 prompt 先测；同时跑 with-skill 与 baseline；断言优先，定性部分再交给 rubric | 资产改造前后跑 L1/L2；关键 Skill 用 `old-skill` 变体做配对比较，不只看 with/without |
| [Agent Skills: designing scripts](https://agentskills.io/skill-creation/using-scripts) | 脚本非交互；`--help` 是接口说明；错误信息说明“发生了什么、期望什么、下一步”；结构化数据走 stdout、诊断走 stderr；支持幂等、`--dry-run`、可区分退出码、可预测输出大小 | 统一入口脚本契约；给高风险动作加 `--dry-run`；补 `--help` 示例；限制日志输出 |
| [OpenAI Codex skill-creator](https://github.com/openai/skills/blob/main/skills/.system/skill-creator/SKILL.md) | 假设模型已经有能力；只写会改变决策的信息；按风险决定具体程度；发现成本要低；reference 只放任务相关信息 | 删除通用解释和重复的“参数优先级”；小 Skill 补结构而不是补篇幅；description 只写能力、触发和边界 |
| [SkillsBench](https://github.com/benchflow-ai/skillsbench) | 紧凑 Skill 通常优于大而全；配对 with/without、3 trials、确定性 verifier、报告负向 lift | 不把“写得更多”当成改进；资产改动必须用配对结果证明没有负向 lift |

共同结论：**正文是决策入口，reference 是条件细节，script 是确定性执行层。** 三者混在一起，模型每次加载都要读一遍命令手册，却可能漏掉“什么时候停、什么不能做、什么算证据”。

## 3. 当前资产审计

结构基线（2026-11-26 工作树，`pnpm skills:audit`）：

| 指标 | 实测 |
|---|---|
| Skill 数 | 23 个 embedded + 5 个 `.agents/skills` |
| `SKILL.md` 总量 | 124.5KB |
| 正文行数 | 18–352 行；`openocd` 352、`jlink` 293、`serial` 227 |
| 估算 tokens | 517–3,779；全部低于 5k 推荐上限 |
| 路由 fixtures | 52/52 通过 |
| 128k catalog | 23 条 / 9,000 bytes / 0 省略 |
| 32k catalog | 14 条 / 6,317 bytes / 9 省略 |
| 审计问题 | 0 error / 0 warning |

上一轮改动范围（`git diff --stat`）：

| 范围 | 改动 |
|---|---|
| `embedded-product-workflow/SKILL.md` | 235 行变更，正文从阶段手册收成 hub |
| 其余 22 个 `SKILL.md` | 单个 3–16 行，主要是 description、`metadata.keywords`、跨 Skill 链接改成文字 |
| `scripts/`、`references/` | 未进入上一轮改动 |

当前具体缺口：

| 缺口 | 证据 | 影响 |
|---|---|---|
| 大 Skill 正文以命令清单为主 | `openocd`、`jlink`、`serial` 的“脚本调用”和“输出格式”占正文很大比例 | 每次加载都付命令手册的 token；决策表、安全规则和停止条件被稀释 |
| 小 Skill 是密集段落，没有稳定骨架 | `rtos-debug` 18 行、`static-analysis` 21 行、`memory-analysis` 25 行、`platformio` 29 行 | 模型能读到内容，但不容易快速定位“前提、执行、证据、停止” |
| 参考文档没有被完整发现 | `eide/references/builder-notes.md` 存在但 `SKILL.md` 未引用 | 文件等于不存在；维护者也看不出它是否仍有效 |
| 参考文档存在跨 Skill 链接 | `rtos-debug/references/gdb-evidence.md` 链接到 `../../workflow/references/gdb-sessions.md` | `read_skill` 明确拒绝 `..`，这个链接实际不可读；应改成“加载 `workflow` 后读 `references/gdb-sessions.md`”的文字指令 |
| 长 reference 没有目录 | `embedded-product-workflow` 的 7 个阶段 reference 为 126–168 行 | 模型分页读取时看不到全文范围，容易只读开头 |
| `operation_mode` 文档与脚本不一致 | 6 个 Skill 文档写了 `operation_mode`；只有 `openocd_run.py` 的 `raw` 分支读取它 | 用户以为“3 = 执行前确认”，脚本实际不会确认；这是安全语义缺口 |
| 破坏性动作没有统一 dry-run | `flash`、`erase`、`write-mem`、`reset`、`clean`、`raw` 等入口 | 无法在不产生副作用的情况下预演命令；只能依赖宿主审批 |
| 核心工具 Skill 缺本目录测试 | `eide`、`gcc`、`jlink`、`keil`、`openocd` 的入口脚本没有 `tests/`；`platformio` 没有本地脚本 | 脚本参数、JSON、退出码和错误路径没有回归证据 |
| 模板已过时 | `docs/skill-template-reference.md` 仍教旧式描述、旧式 parser 和没有边界的 `SKILL.md` | 新 Skill 会继续复制旧结构，审计却仍然通过 |

补充说明：`openocd` 的 3,779 tokens 并没有超过“5k tokens”推荐上限，所以本计划不以“文件太大”为主要理由。真正的理由是**正文承载了太多条件细节**，不符合渐进披露；压缩是结构优化的结果，不是目标本身。

## 4. 目标契约

### 4.1 `SKILL.md` 主体

能力型 Skill 使用同一骨架，允许按工具删减，但不允许关键项缺失：

| 区块 | 写什么 | 不写什么 |
|---|---|---|
| 何时使用 / 何时不用 | 任务类型、触发词、交接给哪个 Skill | 完整工具介绍、通用背景 |
| 前置条件 | 工具、配置、探针、串口、工程入口 | 大段安装教程 |
| 决策表 | 症状/任务 → 子命令 → 读哪个 reference | 所有 flag 的全量枚举 |
| 安全与审批 | 不可逆动作、只读边界、必须确认的条件 | “注意安全”这类空话 |
| 执行与证据 | 最小命令、要保留的回执/日志/测量 | 完整输出 JSON 示例 |
| 停止条件 | 缺什么必须问、什么情况下不能继续 | “尽力而为” |
| References | 每个文件何时读 | 只写“见 references/” |

预算：

| 类型 | 软目标 | 硬上限 | 说明 |
|---|---|---|---|
| 能力型 Skill | 200 行 / 3,000 tokens | 500 行 | 超过软目标先移动条件细节，不先删安全规则 |
| `openocd`、`jlink`、`serial` | 240 行 / 3,000 tokens | 500 行 | 移动命令清单和输出示例后应落在软目标内 |
| hub `embedded-product-workflow` | 100 行 / 2,200 tokens | 120 行 | 保持当前规模，不把阶段方法搬回正文 |
| 小工具 Skill | 40 行 | 80 行 | 加标题和停止条件，不靠增加篇幅 |

正文保留：

- 一个主路径的规范命令，足够让模型知道怎么开始。
- 子命令表、风险等级、前置条件和停止条件。
- 安全规则：不猜 device/target/pin、不可逆动作确认、只读请求不产生写、失败不假称成功。
- 证据要求：命令回执、日志、寄存器/栈/map/波形等可核对材料。

正文移出：

- 完整命令参数和所有示例 → `references/commands.md`，或脚本 `--help` 的 `epilog`。
- 完整 JSON 成功/失败示例 → `references/output.md`。
- 工具特定错误签名和排查树 → `references/troubleshooting.md`。
- 长配置表和架构图 → 对应 reference 或 `config.example.json`。

Description 规则：

- 第三人称；写“做什么 + 何时用 + 何时不用/交给谁”；不写“我可以帮你”。
- 目标 ≤500 字符；不为塞关键词牺牲可读性。
- `metadata.keywords` 只放检索词，不重复 description 的整句。
- 32k 省略的 9 个 Skill 先不动 description；等 L1 证明找回失败再定向缩短。不要为了把 23 条全塞进 32k 而普遍砍描述。

### 4.2 脚本契约

所有入口脚本统一遵守：

| 项 | 要求 |
|---|---|
| 非交互 | 不读 TTY、不等待人工确认；确认由宿主审批或 `--dry-run` + 显式执行完成 |
| `--help` | 说明用途、关键参数、2–3 个示例、退出码；`argparse` 已有基础，补 `epilog` 即可 |
| `--json` | 结构化结果写 stdout；进度、警告、诊断写 stderr |
| 退出码 | `0` 成功；`1` 执行失败；`2` 参数错误；`3` 需要确认/预演未执行（如启用） |
| 错误信息 | 说明发生了什么、期望什么、下一步查什么；不要只抛 traceback |
| 幂等 | 重复执行 scan/list/status 结果一致；自动写回配置要可关闭或明确记录 |
| `--dry-run` | `flash`、`erase`、`write-mem`、`reset`、`clean`、`raw`、`upload` 至少支持预演，返回将执行的命令和风险，不产生副作用 |
| 输出大小 | 默认返回摘要 + 日志路径；大日志用 `--tail`/`--max-lines` 或写文件；不要无界回显 |
| 测试 | 仓库级 runner 覆盖全部入口的 `--help`、参数错误和退出码；核心 5 个 Skill 增加 JSON 形状与成功/失败路径 |

`operation_mode` 的处理：

- 已确认：从新文档和配置示例移除这个通用字段；旧配置 `operation_mode >= 3` 对 OpenOCD `raw` 的 `confirmation_required` 拒绝行为保留。该分支在启动工具前拒绝，Host 完全权限模式不逐次审批，直接删除会让原先被拒绝的调用继续执行。
- P0 按实际权限模式描述审批：工作区模式逐次确认，只读模式不提供写入工具，完全权限无逐次审批；不把脚本字段写成权限边界。
- P2 实现 `--dry-run` 后再更新用法；预演回执明确记录 `executed: false`，不启动外部进程，不写状态或产物。

### 4.3 `references/` 契约

| 规则 | 要求 |
|---|---|
| 一层深 | 所有 reference 直接从 `SKILL.md` 链接；reference 不再链到另一个 reference 作为必经路径 |
| 何时读 | 每个链接旁写清触发条件，例如“目标配置未知时读”“出现 `L6236E` 时读” |
| 目录 | 超过 100 行加 3–6 行“本文包含”；不要求正式 TOC 样式 |
| 体量 | 单文件 ≤200 行；按决策域拆分，不按工具手册章节照搬 |
| 跨 Skill | 不写 `../` 相对链接；改成“用 `read_skill` 加载 `<skill>`，再读 `references/<file>`”的文字指令 |
| 内容 | 只放会改变决策的细节：错误签名、参数矩阵、输出 schema、工具怪癖、排查顺序；不放通用教程 |
| 命名 | 用内容命名：`commands.md`、`output.md`、`troubleshooting.md`、`mux.md`；不用 `notes2.md` |

## 5. 文件级改动

### 5.1 P0：安全与一致性（先做，低风险）

| 文件 | 改动 |
|---|---|
| `jlink/SKILL.md`、`openocd/SKILL.md`、`probe-rs/SKILL.md`、`eide/SKILL.md`、`gcc/SKILL.md`、`keil/SKILL.md` | 从新文档和配置示例移除 `operation_mode`；OpenOCD 保留旧配置 `raw` 拒绝；按宿主实际权限模式描述审批 |
| `openocd/scripts/openocd_run.py` | 保留 `raw` 的 `operation_mode >= 3` 拒绝分支；补回归测试；删除分支会改变既有拒绝行为 |
| `rtos-debug/references/gdb-evidence.md` | 跨 Skill 链接改成 `read_skill` 文字指令 |
| `eide/SKILL.md` | 在“参考”中链接 `references/builder-notes.md`，写明“首次接触 unify_builder/builder.params 时读” |
| `embedded-product-workflow/references/*.md` | 7 个 126–168 行文件加“本文包含” |
| `docs/skill-template-reference.md` | 按第 4 节重写模板；删除通用 `operation_mode` 承诺，保留 OpenOCD 旧配置说明 |

### 5.2 P1：渐进披露（主体改造）

首批只重组 `openocd`、`jlink`、`serial`。`net/can/eide/gcc/keil` 本轮只做适用的 P0 修复，命令清单迁移等首批配对结果出来后再定。

| 文件 | 改动 |
|---|---|
| `openocd/SKILL.md` + `references/commands.md`、`references/output.md` | 正文保留子命令选择、前提、停止条件和成功证据；命令/输出示例移出 |
| `jlink/SKILL.md` + `references/commands.md`、`references/output.md` | 同上；RTT/SWO/GDB 的细节留在 reference |
| `serial/SKILL.md` + `references/mux.md` | mux 架构和后台服务移出；正文保留 scan/monitor/send/hex/log/shell 边界 |
| `net/SKILL.md`、`can/SKILL.md` | 本轮只做 P0；完整示例迁移等首批配对结果 |
| `eide`、`gcc`、`keil` | 本轮只做 P0（`operation_mode`、eide reference、链接）；正文迁移等首批配对结果 |
| `rtos-debug`、`static-analysis`、`memory-analysis`、`platformio`、`pyocd`、`iar`、`makefile`、`modbus`、`visa`、`logic-analyzer` | 只整理有实际判断内容的段落；有需要时补 `前提/执行/证据与停止`，不为凑标题增加文字 |

### 5.3 P2：脚本与门禁

| 文件 | 改动 |
|---|---|
| `*/scripts/*.py` | 给高风险入口加 `--dry-run`；补 `--help` epilog；统一退出码说明 |
| `*/tests/test_cli_contract.py` 或仓库级 runner | `--help` 退出 0；非法参数退出 2 且 JSON 含 `error.code`；`--dry-run` 不调用外部工具 |
| `eide`、`gcc`、`jlink`、`keil`、`openocd` 的 `tests/` | 每个核心入口一条成功 + 一条原生工具失败；核对退出码、日志解析和产物证据；高风险预演断言零外部进程、无状态或产物写入；OpenOCD 加旧配置拒绝 `raw` 的回归 |
| `scripts/audit-skills.ts` | 新增：未链接的 `references/*.md`、长 reference 无目录、正文软/硬预算、`operation_mode` 文档/脚本不一致、description 长度 |
| `scripts/check-skill-scripts.ts`（新增） | 遍历入口脚本跑 `--help` 和非法参数；按平台跳过缺少外部依赖的脚本并写明原因 |
| `package.json` | 新增 `skills:check:scripts`；CI 的 static job 调用 |
| `scripts/embeddedskills-files.json`、`vendor-provenance.json` | 改动脚本/文档后更新哈希和变更摘要 |
| `apps/agent-host/resources/embeddedskills/README.md` | 不手抄子命令表；改为按 frontmatter 生成或链接到 `MCU-STUDIO.md`，审计检查生成结果 |

### 5.4 不改什么

- 不新增 Skill，不拆 4 个阶段 Skill，不改变 `embedded-product-workflow` 的单 hub 结构。
- 不把脚本重写成另一个框架；保留现有 `*_runtime.py` 和 JSON 结果约定。
- 不为了缩短正文删除安全规则、停止条件或证据要求。
- 不把 32k catalog 当成“必须容纳全部 23 条”的硬目标；找回路径优先。
- 不把真实硬件、HIL、CDP 纳入默认 CI。

## 6. 与评估计划的衔接

资产改造是评估的前置，不是替代：

| 阶段 | 运行内容 | 作用 |
|---|---|---|
| 改造前基线 | `skills:audit`、52 条 L1、L2 契约、冻结 Skill/脚本/reference 哈希 | 证明改造前状态可复现 |
| 机械修复后 | L1 全量、L2 契约、`skills:check:scripts` | 防止链接、描述、脚本契约回归 |
| 正文/引用改造后 | L1 + L2；关键 5 个 Skill 用 `old-skill` 变体做 L3 配对 | 证明结构改造没有降低触发和执行 |
| 发版候选 | 按 [Skills 验证计划](2026-11-26-skills-verification-eval-plan.md) 跑 L3a/L3b/L3c ×5 trials | 行为门禁 |

新增 L2 用例先在 `9ecc654` 旧版留档，再用于新版对照。评估计划已增加 **L0.5 资产质量**：只检查内容/脚本/reference 的静态契约，不调用模型；与 L0 合规、L1 路由、L2 宿主契约并列。L0.5 失败不应被 L3 的高分掩盖。

## 7. 执行顺序

| 阶段 | 内容 | 退出条件 |
|---|---|---|
| 0 | 冻结基线：audit、L1、L2、文件哈希、catalog 数据 | 基线报告可复现 |
| 1 | P0 安全与一致性：`operation_mode`、跨 Skill 链接、eide reference、长 reference 目录、模板 | 0 个文档/脚本语义冲突；链接全可读 |
| 2 | P1 渐进披露：首批 `openocd`、`jlink`、`serial`；`net/can/eide/gcc/keil` 的清单迁移等首批配对结果 | 正文软目标达标；关键信息未丢失 |
| 3 | 短 Skill 整理：10 个短 Skill 只整理有实际判断的段落 | 每个 Skill 能在 30 秒内定位执行入口和停止条件 |
| 4 | 脚本契约：`--dry-run`、`--help`、退出码、contract tests、5 个核心 Skill 的 fake 测试 | 脚本契约全绿；无交互式等待 |
| 5 | 门禁与文档：审计扩展、CI、模板、provenance | `pnpm skills:audit`、`skills:check:scripts`、`test:skills` 通过 |
| 6 | 评估回归：L0.5 + L1/L2 全量，首批 old-vs-new L3 | L0.5/L1/L2 全绿；无关键项负向 lift |

## 8. 验收标准

- `pnpm skills:audit` 0 error / 0 warning；`--strict` 只用于 core-only 导出检查，单独记录。
- 所有 `references/*.md` 都从对应 `SKILL.md` 链接，并写明“何时读”；超过 100 行的 reference 有“本文包含”。
- 0 个 reference 使用 `../` 跨 Skill 链接；跨 Skill 协作全部改成 `read_skill` 文字指令。
- 能力型 `SKILL.md` 行数和 token 软目标只作审查提示；超过时先说明理由，不为了数字删安全规则。硬上限 500 行；`openocd`、`jlink`、`serial` 首批按 240 行 / 3k tokens 审查。
- 在依赖可用环境中所有入口脚本 `--help` 退出 0；缺依赖的脚本记录跳过原因；非法参数退出 2 且 JSON 含 `error.code`；高风险入口 `--dry-run` 返回 `executed: false`，不启动外部进程、不写状态或产物。
- 新文档和配置示例不再出现通用 `operation_mode`；OpenOCD 旧配置 `>= 3` 拒绝 `raw` 的回归通过；审批描述与 `docs/security.md` 的实际权限模式一致。
- `eide`、`gcc`、`jlink`、`keil`、`openocd` 至少各有一条成功和一条原生工具失败测试；OpenOCD 另有旧配置拒绝 `raw` 回归；`test:skills` 全绿。
- L0.5、L1 52/52、L2 契约 100% 全绿后才进入 live eval；32k 被省略 Skill 的找回率 ≥90%。
- 首批 `openocd/jlink/serial/eide/keil` 的 old-vs-new 配对无负向 lift；成本不超过基线 120%。
- `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm test:skills`、`pnpm verify:docs`、`pnpm verify:vendor` 通过。

## 9. 风险与回滚

- **过度瘦身丢失操作细节**：每个动作至少保留一个规范命令；细节放 reference；用 L2/L3 验证。
- **脚本改动破坏上游兼容**：优先加参数和测试，不改默认行为；所有改动更新 provenance 哈希。
- **`operation_mode` 语义变化引起误解**：新文档不再承诺通用字段；OpenOCD 旧配置的 `raw` 拒绝必须保留并有回归，避免完全权限模式下原本被拒绝的调用继续执行。
- **描述调优过拟合**：holdout 不参与调参；先修结构和脚本，再动 description。
- **32k 仍省略关键 Skill**：优先保证 `skill_search` 找回；不把全部 description 砍短。
- **测试依赖真实工具**：核心测试用 fake executable；真实工具只做用户授权的 HIL。
- **模板与审计不同步**：模板、审计、CI 同一次改动提交；先 warning 后 error。

## 10. 已拍板

| 项 | 决定 |
|---|---|
| 范围 | 先做 P0、`openocd/jlink/serial` 三个大 Skill 和 10 个短 Skill；`net/can/eide/gcc/keil` 本轮只做适用 P0，命令清单迁移等首批配对结果 |
| 正文预算 | 分档；行数和 token 软目标只作审查提示，不为了数字删安全规则 |
| `operation_mode` | 新文档和配置示例移除；OpenOCD 旧配置 `raw` 拒绝保留；P0 按实际权限模式描述审批，P2 实现 `--dry-run` 后更新用法 |
| 脚本测试 | 全入口契约 + `eide/gcc/jlink/keil/openocd` 的 fake executable 成功/失败测试；预演零外部进程、无状态/产物写入；OpenOCD 旧配置回归 |
| 评估顺序 | 冻结 `9ecc654` 的 Skill、catalog 和 52 条 fixture；L0.5、L1、L2 全绿后进入 live eval；首批 old-vs-new 用 `openocd/jlink/serial/eide/keil` |
| 场景与门禁 | 核心 24 + 扩展 14；holdout 放本地或私有分支；发布用硬 veto、关键项 100%、聚合软门禁、人工签字 |
| 负向统计 | 按独立场景计数，重复 trials 单独报告；单侧 95% Wilson 上限，`0/60` 约 4.3% |
