# McuStudio Harness：工程手册

[产品与验收](product.md)定义交付范围；本文是工程入口与索引，文档分类和事实归属见[文档标准](AGENTS.md)。

| 主题 | 归属 |
|---|---|
| 总架构、进程关系、包职责、DSH 与 Pi 复用边界 | [architecture.md](architecture.md) |
| 安全、权限、审批、凭据、Windows ACL 与执行边界 | [security.md](security.md) |
| 安装、启动、模型与会话配置、常用命令、CI | [development.md](development.md) |
| 检查矩阵、证据层级、桌面 E2E 授权 | [testing.md](testing.md) |
| MCU 资源、工程创建、工程会话与外设接入 | [工程创建链路](architecture.md#工程创建与固件会话)、[桌面入口](subsystems/desktop-renderer.md#工程资料与知识库)、[知识包加载与查询](subsystems/knowledge-skills.md) |
| 共享协议、工具和 Pi 运行时的具体契约 | [subsystems/README.md](subsystems/README.md) |
| 子智能体后续范围与验收 | [产品后续范围](product.md#子智能体后续范围待排期)；排期估算见[2026-11-16 历史快照](research/2026-11-16-subagents-dsh-alignment-plan.md) |
| 从真实缺陷提炼、评审必须执行的规则 | [defensive-patterns/README.md](defensive-patterns/README.md) |
| 真实事故的机制、时间线与护栏 | [postmortem/README.md](postmortem/README.md) |
| 历史实施状态、审查修复项和实验证据 | [Coding 能力补齐快照](research/2026-11-15-coding-capability-status.md)、[HAR 快照](research/2026-11-15-har-experiments.md) |

## 文档与仓库维护

文档分层、事实归属、写作与校验规则见[文档标准](AGENTS.md)；提交与 PR 规则见 [CONTRIBUTING.md](../CONTRIBUTING.md)。
