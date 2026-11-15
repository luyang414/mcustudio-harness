---
name: mcu-verifier-change
description: Use when changing the retained task SuccessContract, Verifier, completion state machine, or RegressionSet.
---

# Compatibility task contract

仅修改兼容 task 的契约、Verifier、状态机、RegressionSet 或 `report_completion` 时使用；不把这套流程设为基础 Coding 的前置。

1. 对照[完成语义](../../../docs/product.md#完成语义)和[测试规则](../../../docs/testing.md#测试与检查)。
2. 保持 `passed` / `partial` / `failed`、retryable、unmetItems、vetoes 与预算语义；`partial` 终态，一票否决不重试，预算耗尽失败。
3. `report_completion` 只置 `awaiting_verification`，Verifier 是唯一完成裁决；humanGate 只能在 passed 后允许人工确认，自然停止不自动通过。
4. 保留或补充假成功、三态、人工门禁、取消和恢复的负向测试，核验真实状态与事件。
5. 按[文档标准](../../../docs/AGENTS.md)同步受影响文档，报告实际测试命令、退出码及状态迁移证据。
