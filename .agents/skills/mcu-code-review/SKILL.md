---
name: mcu-code-review
description: Use when reviewing a mcustudio-harness change for correctness, architecture, security, and regression risk.
---

# Code review

1. 读取 [AGENTS.md](../../../AGENTS.md)、[文档标准](../../../docs/AGENTS.md)、[产品](../../../docs/product.md)、[工程入口](../../../docs/engineering.md) 和完整变更；区分既有未提交成果与本次范围。
2. 按变更面读取[缺陷防范](../../../docs/defensive-patterns/README.md)及其对应页面，将其中规则作为评审检查点；检查独立 Host、renderer 边界、Pi 单一适配入口、消息真源、DSH 本地源码与来源许可；基础 Coding 不装配 Proposal / Verifier。
3. 检查实际副作用、审批前后参数一致性、取消/断开/恢复、路径与沙箱降级。改兼容 task 时检查 Verifier 独占 done 与假成功负向证据。
4. 检查删除的代码是否无消费者，删除的测试是否被实际行为覆盖；不以旧阶段编号判断测试无用。
5. 检查文档分层（[文档标准](../../../docs/AGENTS.md)）、技能和门禁同步，无私有内容或凭据。输出问题位置、影响与证据，区分阻断和建议；人工负责最终批准。
