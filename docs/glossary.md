# 术语表

| 术语 | 含义 |
|---|---|
| Agent Desktop | 本产品的架构称谓，不是对外品牌名 |
| McuStudio Harness | 开发期暂用名（provisional）；仅用于开发构建，最终品牌名待定 |
| MCU Studio / 现有 mcustudio | 现有外部专业软件，非本产品；与本产品无隶属关系 |
| Domain Pack | 领域能力包：Profile / Tools / Skills / 验证器 / 回归集 / 知识库连接器 / 权限策略 |
| Run / Task | 一次执行（含 attempt 序列）/ 跨 Session 的工作目标聚合 |
| Harness | 围绕模型的执行基础设施（Agent Host 核心），纯技术术语 |
| Verifier | 模型之外的判定者，唯一有「批准完成」权力 |
| AgentRevision | Agent Profile 某时刻的不可变配置快照 |
| Proposal | 一次副作用操作的不可变提案记录 |
| Trace Replay | 不调模型、不执行工具，按已记录语义事件重建时间线 |
| Execution Replay | 重新执行模型请求与工具调用；第一版不做 |
| 受限执行模式 | Windows 主方案为 DSH 式 ACL 原生受限执行（`partial`，非安全沙箱） |
| 参考实现库 | DSH 源码定位：只借鉴/移植独立实现/复用样式，不作为依赖或运行时 |
| 语义事件 | Host 自定义的中立事件类型，与 Runtime 无关 |
| SuccessContract | 单次 Run 的确定性验收契约 |
| RegressionSet | 回归资产与统计指标口径（Pass@k / Pass^k / Pass^1） |
