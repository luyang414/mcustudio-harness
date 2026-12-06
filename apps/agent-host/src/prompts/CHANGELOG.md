# 系统提示词变更记录

本文件记录会改变模型可见静态前缀的改动（system prompt、工具声明、技能目录描述），供 SP-14 评估与回溯。版本号是 `promptBundleVersion()` 的 content hash，不手写 semver。

## 2026-12-06 — Skill 使用说明

- MCU 提示词要求向用户说明 Skill 名称，并区分读取内容和实际执行。用户需要定位文件、查看源码或复现步骤时才列出相关路径。

## 2026-12-03 — Windows Ninja 构建授权

- MCU 工作区权限提示将已确认使用 Ninja 的 Windows CMake 配置与构建交给 `gcc` Skill 的命令级审批流程，避免等待已知的隔离超时。

## 2026-12-03 — 外设接入 Skill 路由

- MCU 提示词将外设代码和设备端输出的改动指向 `firmware-workflow` 的 `references/peripheral-integration.md`，已给出的接线或追加编译请求仍走该入口。

## 2026-11-28 — release-readiness Skill 路由

- 变更：`<skill_policy>` 要求 build 通过后“能否发布 / ready to release / 把编译通过当功能验证”的**第一步**是 `read_skill('firmware-workflow')`，不得先调用 `list_files`/`read_file`/`find_files` 或运行项目命令，也不得用 `embedded-product-planning`、目录列表或 build 退出码替代；区分 build、flash、debug 和 on-target 观察证据。
- 影响：静态前缀变化，`promptBundleVersion` 变化；不修改任何 Skill 正文。
- 测试：`coding-system-prompt.test.ts` 断言新增路由文本并更新 snapshot。
- 权限升级：bundled Skill 脚本在 Host 只读 Skill 根下先尝试 workspace-write；只有 Host 拒绝脚本路径/可执行文件时才请求 `danger-full-access`，避免预先升级。
- 仪器路由：示波器/逻辑分析仪选择、VISA/SCPI、SPI/I2C 探测设置先加载 `instrument-control`；实际 Saleae 抓包仍加载 `logic-analyzer`。
- Makefile 路由：头文件依赖、并行构建竞态、生成依赖缺失先加载 `makefile`。

## 2026-11-25 — 评估集与收尾（SP-03/09/14）

- SP-09：`<agent_status>` 改为 `turn_end` 末尾 `custom_message`，不再拼进 system prompt；包含 goal/phase、permission、plan_mode、changed_files、todo 计数与 goal blocked 的 unresolved。Host 快照把同一份状态挂到最后一条完成的 assistant 消息的 contextInjections，UI 轨迹可见。checks 不合成，保留工具回执证据。
- SP-14：新增 `scripts/lib/system-prompt-evaluation-fixture.ts`，覆盖缺信息、简单编辑、多文件、失败测试、知识问题、技能路由、权限模式 7 类任务；评估 runner 校验覆盖并写入报告。
- SP-03/12：`docs/subsystems/runtime-pi.md` 记录 6 个代表变体与缓存边界；测试补同模式重复构建字节一致、动态上下文不进静态前缀。

## 2026-11-25 — 技能描述补全路由边界（SP-08 收尾）

- 变更：剩余 10 个技能描述补 “Do not use …; use …” 边界（esp-idf、logic-analyzer、memory-analysis、modbus、net、platformio、rtos-debug、static-analysis、terminal、visa）。

## 2026-11-25 — 技能描述统一英文 + 隐藏中文触发词

- 变更：`embeddedskills/*/SKILL.md` 的 `description` 全部改为英文，与 system prompt/工具描述一致。
- 变更：每个 Skill 新增 `keywords:`，保留中文触发词；`searchSkillCatalog` 纳入关键词打分，`formatSkillIndex` 不渲染，模型可见目录只有英文描述。
- 影响：技能目录摘要变化；`skillCatalogVersion` 与检索输入变化，静态前缀中的技能索引随之变化。
- 测试：`skill-catalog.test.ts`（含“keywords 不进目录”）、`embedded-skills.test.ts`。

## 2026-11-25 — 固定 few-shot（SP-10）

- 变更：静态前缀新增 `<examples>`，三条稳定示例：缺阻塞信息先提问、读→改→验证→报告、MCU 事实先加载 kb-*/mcu-peripheral-config 再查 `mcu_knowledge`（仅知识开启时出现）。
- 影响：静态前缀变化，`promptBundleVersion` 变化；示例固定不动态检索。
- 说明：按计划仅在评估显示对应失败模式时启用；当前作为固定基线，待真实评估复核后决定保留或调整。

## 2026-11-25 — 高风险工具描述补边界/示例/协作（SP-07）

- 变更：`read_file`/`find_files`/`search_files` 补参数示例；`write_file`/`edit_file` 补「先读、优先 edit_file」协作规则；`exec_command` 补 executable+args 示例；`read_output` 补「仅截断后按 toolCallId 调用」；`todo_write` 补「计划阶段用 exit_plan_mode」。
- 影响：工具声明变化，`promptBundleVersion` 变化；行为不变，工具单测通过。

## 2026-11-25 — 代码生成末尾状态栏（SP-09）

- 变更：`coding-service.ts` 的 `contextSuffix` 末尾追加 `<agent_status>`，由 `formatAgentStatus()` 从实际状态生成 goal/phase/permission/plan_mode/changed_files。
- 边界：checks、unresolved、todo 进度不在此合成，保留原始工具/回执证据。
- 影响：动态后缀变化，静态前缀不变，`promptBundleVersion` 不变。

## 2026-11-25 — 技能描述补路由边界（SP-08）

- 变更：`firmware-workflow`、`eide`、`keil`、`gcc`、`iar`、`makefile`、`serial`、`pyocd`、`openocd`、`jlink`、`probe-rs` 的 description 补「何时不用、改用哪个」，形成“构建 / 烧录调试 / 串口”三类互斥路由。
- 影响：技能目录摘要变化，会进入技能索引与 bundle hash（当评估 runner 纳入 skill catalog 时）。
- 说明：改用词避免在 description 里点名其它技能造成 `skill_search` 关键词互相抢占；其余技能暂不改，待评估证据后按同一模式处理。

## 2026-11-25 — 工具描述统一为英文（SP-01/07）

- 变更：`packages/agent-host/src/coding-tools.ts` 与 `coding-service.ts` 中 `mcu_peripheral_edit` 的工具/参数描述由中文改为英文，与英文 system prompt 使用同一技术语言。
- 影响：工具声明变化，`promptBundleVersion` 变化；工具行为不变，相关工具单测通过。
- 测试：`packages/agent-host/tests/{coding-files,workspace-*,coding-command-access,coding-todo,output-store}.test.ts`。

## 2026-11-25 — 结构化与任务 SOP（SP-02/03/04/05/11）

- 变更：`coding-system-prompt.ts` 从平铺段落改为 `<role>`、`<task_loop>`、`<working_rules>`、`<tool_policy>`、`<knowledge_policy>`、`<edit_policy>`、`<execution_policy>`、`<verification_policy>`、`<untrusted_data>`、`<output_policy>` 分段。
- 变更：新增 5 步任务 SOP（理解取证 → 计划 → 编辑 → 验证 → 报告）与停止/提问条件。
- 变更：新增输出风格（结论先行、`file_path:line_number`、工具调用前不旁白、不加 emoji）。
- 影响：静态前缀文本变化，`promptBundleVersion` 变化；行为预期不回归。
- 测试：`coding-system-prompt.test.ts` 的快照与哈希基线随本次更新。
