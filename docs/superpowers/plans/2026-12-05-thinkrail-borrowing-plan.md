# ThinkRail 功能借鉴实施计划

> **实施时**使用 `superpowers:executing-plans` 按任务推进。每项独立验证和评审，可分别交付。此计划记录实施顺序和拟验收场景，产品与工程基线见[产品与验收](../../product.md)和[工程手册](../../engineering.md)。

**目标**　缩短从构建报错到定位源码、从会话恢复到审查改动、从任务完成到打开交付物的路径，并为提示词复用、工作树管理和会话诊断安排独立任务。

**实现边界**　保留 DSH RC5 界面、Electron 桌面桥及 Pi 会话运行时。使用现有工作区、会话归属与路径校验。ThinkRail 固定参考提交为 `fcce03664c6cdae4127ff2ed13f3c683c5c5ecca`。已有队列、模型配置、通知、Skill 发现和受控只读子智能体原样作为基线。直接复用上游代码时按[复用边界](../../architecture.md#dsh-复用边界)同步 [JSON 台账](../../../vendor-provenance.json)、[来源说明](../../../vendor-provenance.md)和许可。 [上游提交](https://github.com/JetBrains/thinkrail/tree/fcce03664c6cdae4127ff2ed13f3c683c5c5ecca)

| 顺序 | 任务 | 交付范围 |
| --- | --- | --- |
| 第一批 | 1. 从终端报错跳源码 | 工程内文件按行定位，先覆盖 GCC/CMake，按实际日志扩展 Keil/IAR |
| 第一批 | 2. 重启后查看每轮改动 | 保存本轮改动和逐文件对比，重开会话后只读查看 |
| 第二批 | 3. 会话交付物卡片 | 显式交付用户应打开的本地成品 |
| 第二批 | 4. 从会话保存 Prompt 模板 | 手动保存、编辑和复用，按使用证据扩展重复指令提示 |
| 延后 | 5. Git 工作树管理 | 先盘点分支、脏状态和合并证据，再做创建、附加和清理 |
| 第三批 | 6. 会话洞察 | 先做本地只读诊断，复用已有轨迹与请求证据 |

## 第一批 · 定位源码与恢复改动历史

### 任务 1 · 从终端报错跳源码

**入口**　[DSH 终端](../../../vendor/dsh-frontend/source/packages/client/ui-sidebar-terminal/src/client/terminal.tsx)、[桌面终端适配](../../../apps/desktop/renderer/src/adapters/desktop-client/terminal.ts)、[PTY 管理](../../../apps/desktop/src/user-terminals.ts)和[工作区文件校验](../../../apps/desktop/src/scoped-workspace-files.ts)。 [ThinkRail 解析器](https://github.com/JetBrains/thinkrail/blob/fcce03664c6cdae4127ff2ed13f3c683c5c5ecca/apps/web/src/panels/terminalLinkParse.ts)

- [x] 覆盖相对位置、盘符绝对路径、带空格的路径、诊断误匹配、非法行列号和终端换行。GCC 样例已用 ARM GCC 15.2.1 核对，CMake 绝对路径格式使用离线夹具。
- [x] 在 DSH xterm 中注册文件位置链接，点击时按终端所属工作区与可信 cwd 解析。当前 PTY 元数据记录的是启动 cwd，子目录切换后的相对路径需要可信的 cwd 来源。缺少这项证据时，只有具备可验证基准的路径才能打开。校验真实路径及会话归属，复用文件预览并定位行列。
- [x] 验证切换工程后的迟到点击、同名文件、文件已删除、目录穿越和链接指向工程外。预览行为仅打开已校验文件，解析失败保留终端原文。运行 `pnpm exec vitest run apps/desktop/tests/user-terminals.test.ts apps/desktop/renderer/tests/terminal-stream.test.ts`，将新增解析与路径回归接入这两个测试入口或同批运行。

- [ ] 在真实桌面验证默认 DSH xterm 链接能打开右侧预览并定位到正确行列，切换工程后的旧链接无法访问原路径。按仓库桌面检查规则执行。
- [ ] 收集 CMake、Keil 和 IAR 原生诊断样例，核对现有格式与后续兼容需求。交互终端取得可信命令目录后再接相对路径跳转。

### 任务 2 · 重启后查看每轮改动

**入口**　[轮次记录器](../../../apps/agent-host/src/turn-changes.ts)、[历史改动协议](../../../packages/desktop-protocol/src/coding-turn-changes.ts)和 [DSH 改动读取](../../../apps/desktop/renderer/src/adapters/desktop-client/turn-changes-fetch.ts)。 [ThinkRail 轮次记录器](https://github.com/JetBrains/thinkrail/blob/fcce03664c6cdae4127ff2ed13f3c683c5c5ecca/packages/server/src/turns/turns.ts)

- [x] 在临时工程跑完一轮文件修改，重建 Host 后通过同一会话、轮次与事件序号读摘要和逐文件对比。另改当前工作树，再读该轮，核对历史仍来自结算时的快照。覆盖两个工程的同名文件、预先存在的脏改动、用户并发编辑和带历史记录的旧会话。
- [x] 复用现有开始与结束快照，在权威结算时将有界摘要及对比数据原子写入现有本地状态目录，绑定工作区、会话和轮次。按现有文件上限记录截断，并定义保留上限及按会话清理策略。已有快照缺失、损坏或被清理时返回具体的不可用状态。
- [x] 把历史查看接回原 DSH 改动卡和审查页。区分轮次期间观察到的差异与可信文件工具回执，历史记录仅用于查看。继续按[安全撤回契约](../../product.md#待补齐需求)验证撤回资格与并发冲突。
- [x] 运行 `pnpm exec vitest run apps/agent-host/tests/turn-changes.test.ts apps/agent-host/tests/coding-snapshot-projection.test.ts packages/desktop-protocol/tests/coding-turn-changes.test.ts apps/desktop/renderer/tests/turn-changes-fetch.test.ts`。另覆盖落盘失败、截断和数据清理后仍能打开会话。

## 第二批 · 交付与复用

### 任务 3 · 会话交付物卡片

**入口**　[DSH 的 present 卡片](../../../vendor/dsh-frontend/source/packages/client/ui-deliverables/src/client/index.ts)、[Host 会话服务](../../../apps/agent-host/src/coding-service.ts)和[工作区文件校验](../../../apps/desktop/src/scoped-workspace-files.ts)。 [ThinkRail 显式交付工具](https://github.com/JetBrains/thinkrail/blob/fcce03664c6cdae4127ff2ed13f3c683c5c5ecca/thinkrail-extensions/outputs/server/presentFiles.ts)

- [x] 以构建报告 Markdown、外设配置 CSV 和架构图 SVG 做离线夹具。用户在最终回复中收到成品卡，可以从当前会话打开实际文件。一次交付只登记模型选定且校验通过的路径，草稿和中间文件由模型留在工作区。
- [x] 接入现有卡片与预览链，在 Host 验证工作区内路径、文件类型和读取权限，提交带相对路径及来源轮次的交付回执。恢复既有历史时重新校验文件，显示缺失或不可预览状态；显式指定到其他获准位置的文件按原工作流报告实际位置。交付记录独立于构建和烧录资格。
- [x] 用 Host 工具与 renderer 适配回归覆盖多个文件、重复路径、工作区外路径、链接逃逸、文件被删及重开。SVG 等预览沿用现有文件预览的内容限制，测试中确认卡片点击只走工作区读取和预览回调。

### 任务 4 · 从会话保存 Prompt 模板

**入口**　[桌面 Prompt 存储](../../../apps/desktop/src/prompt-templates.ts)和 [Pi 资源与会话](../../subsystems/runtime-pi.md)。 [ThinkRail 从历史保存模板](https://github.com/JetBrains/thinkrail/blob/fcce03664c6cdae4127ff2ed13f3c683c5c5ecca/apps/web/src/chat/HistoryOverlay.tsx) · [重复指令检测](https://github.com/JetBrains/thinkrail/blob/fcce03664c6cdae4127ff2ed13f3c683c5c5ecca/packages/server/src/history/repeats.ts)

- [x] 在用户消息操作中提供「保存为 Prompt 模板」，打开共用模板编辑器。预填原消息正文供编辑，选项目或全局作用域，展示目标位置，确认后调用模板写入与 Pi 刷新路径。同名冲突保留已有文件，取消保持原消息和文件状态。
- [x] 测试项目/全局、同名冲突与取消、刷新后从 `/` 菜单可见、Pi 展开参数、切换项目因而失去原项目的可见性，以及执行前模板被删除或替换。覆盖模板保存时从历史读取被省略的原始正文。
- [ ] 根据手动保存使用情况评估本地重复提示。试点只在草稿处提醒，排除短句、路径引用和长日志，允许忽略。跨会话扫描遵守当前可见目录与读取上限，提示在后台完成，保存仍走人工确认。Skill 与 `AGENTS.md` 草稿可作为后续设计，单独核对规则写入和资源生效边界。

## 延后 · Git 工作树管理

### 任务 5 · Git 工作树管理

**入口**　[现有工作区登记](../../../apps/desktop/src/local-workspaces.ts)、[工作区查询](../../../apps/desktop/src/query-workspaces.ts)和 [Git 变更面板](../../../apps/desktop/renderer/src/mcu/GitChangesPanel.tsx)。 [ThinkRail 工作树模型](https://github.com/JetBrains/thinkrail/blob/fcce03664c6cdae4127ff2ed13f3c683c5c5ecca/packages/server/src/workspaces/SPEC.md)

- [ ] 先实现只读盘点。用 `git worktree list --porcelain -z` 识别主检出、附加工作树、锁定和缺失路径，对每项显示分支或 detached HEAD、脏状态、目标分支及是否已被目标分支包含。祖先关系检测必须注明所用目标 ref。Squash/rebase 或远端状态不明时显示证据不足，避免据此判断可清理。
- [ ] 在临时 Git 仓验证合并或未合并、有未提交内容、锁定、detached HEAD、路径含空格、目录不存在和 Git 失败。扩展 `apps/desktop/tests/local-workspaces.test.ts` 与 `apps/desktop/tests/query-workspaces.test.ts`，断言只读路径不写分支、索引或工作树。
- [ ] 盘点交付后再扩展基线选择、创建、附加和清理。明确托管与外部工作树归属，两者均可取消登记。执行删除前重新验证绝对路径、工作树归属、会话活动、Git 状态及用户选定的目标。主检出、活动工作树与证据不足的内容保留，冲突由界面报告。用临时仓库覆盖变更后重新确认、失败后重试和中断恢复。

## 第三批 · 会话诊断

### 任务 6 · 会话洞察

**入口**　[轨迹分析脚本](../../../scripts/analyze-coding-trajectory.ts)、[请求证据](../../../packages/runtime-pi/src/request-evidence.ts)和 [Pi 运行时文档](../../subsystems/runtime-pi.md)。 [ThinkRail 会话分析](https://github.com/JetBrains/thinkrail/blob/fcce03664c6cdae4127ff2ed13f3c683c5c5ecca/pi-extensions/session-insights/src/analysis.ts)

- [x] 扩展本地轨迹分析，用已记录事件区分模型尝试耗时、工具耗时、计划退避、请求 token 与缓存情况。保留事件定位和未知值，模型尝试和工具调用分别列出。 [单会话分析](../../subsystems/runtime-pi.md#本地会话洞察)
- [x] 用两份同条件的合成会话分别定位模型慢与构建慢，覆盖模型重试、构建失败后重跑、缺少采样和压缩结果。父、子用量及合计沿用既有口径。 [检查矩阵](../../testing.md#测试与检查)
- [ ] 单会话诊断稳定后再评估工程内聚合和桌面面板。按已有登记读取历史，增量摘要可重建，保存汇总指标与定位 ID，继续从 Pi 与 Host 记录按需读取正文。覆盖缓存损坏、追加写入、取消扫描、会话移除和资料缺失。

## 每批交付检查

- [ ] 开工时确认当前分支、既有变更与验收范围。使用合成数据、临时工程或 Git 仓建立回归。先运行对应单元测试，涉及协议运行 `pnpm typecheck`，涉及默认 DSH 入口运行 `pnpm desktop:dsh:build`，来源移植运行 `pnpm verify:vendor`。桌面 E2E、CDP 和真实窗口验收按[检查矩阵](../../testing.md#测试与检查)执行。
- [ ] 按交付范围更新产品验收和工程事实，保留各自归属，运行 `pnpm verify:docs` 和 `git diff --check`。各批单独记录已取得的验证结果及仍需采集的工具链、真实模型或桌面证据。

### 第三批验证（2026-12-06）

- `pnpm test` 通过 2,594 项、跳过 13 项。定向运行轨迹分析、Pi 模型事件和 Host 用量测试，共通过 45 项。用合成日志运行 CLI，验证旧日志报告 `unavailable` 并保留未归属计数，默认输出仍使用原有汇总。
- `pnpm typecheck`、`pnpm lint`、`pnpm verify:docs`、`pnpm verify:vendor` 和 `git diff --check` 通过。桌面 E2E、真实 Electron 窗口和安装包验收待执行。
