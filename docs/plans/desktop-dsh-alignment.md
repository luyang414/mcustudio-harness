# DSH 桌面功能对齐实施计划

目标与边界见[桌面需求修订](../requirements/public/desktop-alignment.md)。DSH 源码对照固定在 `fcc0ad462`；按功能记录触发条件、结果及负向场景，不以文件复制量判定进度。

| 批次 | DSH 对照面 | 交付与对照测试 |
| --- | --- | --- |
| 1. 桌面任务 | Electron 生命周期；`ui-chat`、`ui-approval`、`ui-deliverables` | 选择本地工程目录，独立 Host、断线可见、聊天记录、输入/停止、逐次审批、Diff、构建和验证。现有 MVP 的命令行配置可作为开发入口；验收时从窗口完成任务。 |
| 2. 工作空间 | `ui-workspace`、`ui-session`、`ui-sidebar-files`、`ui-sidebar-documentpreview`、`ui-sidebar-terminal` | 最近工作区、会话列表与恢复、文件树与预览、终端、产物；同工作区不同 Session 隔离，关闭和恢复场景可重放。 |
| 3. 工作流 | `ui-model-selection`、`ui-attachment`、`ui-commands`、`ui-skill`、`ui-plan`、`ui-goal`、`ui-user-questions`、`ui-permission-presets` | 模型切换、附件、指令、技能、计划、交互问题与权限预设；权限档位、模型失败、工具链缺失都有可见结果。 |
| 4. 桌面运维 | `apps/desktop` 欢迎页、原生窗口与托盘、CLI、安装器、更新、语言与快捷键 | Windows 优先，功能对照关窗与退出、重启、安装升级、卸载；发布服务使用自有身份，升级验收独立于开发版冒烟。 |
| 5. 扩展能力 | `ui-plugin-*`、`ui-settings-*`、`ui-schedule`、`ui-jobs`、`ui-workflow-run`、`ui-subagent`、`ui-agent-team`、浏览器侧栏 | 按 DSH 入口逐项核对通用 Agent 平台能力；使用现有安全与审批契约，多个 Agent 独立于首批单 Agent 验收。 |

首批按三步施工：

- [ ] 把现有 MVP 的装配入口迁入独立 Host，由 Electron `utilityProcess` 启动。主进程管理窗口、目录选择与进程退出，通过私有 RPC 转发任务、审批和停止；审批绑定当前 Run 和 Proposal。复用现有 Session、事件与 Verifier。
- [ ] 先移植 DSH 的生命周期模块、React 基元、对话输入、审批卡片和 Diff 展示。对依赖 DSH store、RPC 或插件的组件替换数据接入层；从 Host 快照显示真实任务状态、隔离降级和验证结果，断开时禁用执行动作。切换前保留现有 MVP 作为回归对照。
- [ ] 固定一个可离线复跑的小型 MCU C 工程。让 Agent 阅读工程、提出改动，用户看 Diff 并审批，随后审批并执行白名单构建命令；以磁盘差异、构建退出码和 Verifier 事件验收。Windows 实机烧录单列，使用已选板卡和烧录器做验收。

同一个工程夹具分别覆盖批准、拒绝、等待审批时停止、旧审批失效、构建失败、工具链缺失与关闭后恢复。拒绝或停止后文件保持不变；构建失败不得显示完成；恢复后不得自动重跑结果未知的命令。日常回归用固定模型响应驱动桌面操作，真实编译器的构建用例在装有工具链的环境另跑。

对齐测试按「DSH 入口与前置条件 → 用户动作 → 可见结果 → 失败或取消行为 → 本项目测试证据」登记。对话、文件、窗口等公共流程在两边使用相同用例；Proposal、Verifier 和审计由本项目另测。首批只验收桌面任务闭环，其余入口按表逐批验收。
