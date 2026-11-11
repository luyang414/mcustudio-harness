# @agent-desktop/context-engine

上下文编排：静态前缀稳定、动态只追加末尾、Skills 渐进披露、状态栏、注入防线、AgentRevision 快照。

## 约束

- 只消费 `@agent-desktop/runtime-pi` 暴露面（提示词构建、Skills 索引/正文），不直接 import Pi。
- Skills 复用 Pi 的 `loadSkills` 发现层（`DefaultResourceLoader` 底层同一实现）；不启用其急切注入，以保持静态前缀稳定并按命中披露正文。
- 静态前缀只由构造期常量与工具白名单派生；时间戳、租户、模式开关只能进入 `build()` 的动态段或状态栏。
- 前缀作为缓存边界暴露 `boundary`（UTF-8 字节长度）与 `prefixHash`；连续两轮必须字节相同。

## 模块

- `ContextAssembler`：前缀 + 动态段 + 末尾状态栏；工具返回值/网页/文件内容自动包裹为 `<untrusted-data>`。runtime-pi 在每次模型请求前（`context_with_system`）重建提示词，`tool_result` 钩子复用同一实现包裹真实工具输出（`exec_command` 只包裹 stdout/stderr）。
- `SkillCatalog`：索引常驻静态前缀、正文按命中进动态段、资源路径不内联；正文在打开目录时一次性读取并与哈希绑定，`contentHashes()` 与披露内容来自同一快照，改盘不会造成 Revision 与实际正文不一致。
- `renderStatusBar`：代码维护的单行状态，动态内容中的 `[mcu-status]` 会被转义。
- `createAgentRevision` / `RevisionStore`：配置快照哈希 + `rev-<hash16>` 引用，一次写入不可覆盖；`runtime-pi` 的 `revisionRef` 随 `run.started` 落库。
- `createHostContextProvider`：收敛成 `runtime-pi` 的 `HostContextProvider`；生产装配入口是 `@agent-desktop/agent-host` 的 `buildSessionContext()`（装配器 + Skills + Revision 一次构建）。
