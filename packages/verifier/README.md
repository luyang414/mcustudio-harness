# @agent-desktop/verifier

L0 契约层：`SuccessContract` / Verifier / 完成状态机 / `RegressionSet`。不依赖 Pi、DSH 或任何运行时。

## 职责

- **验证世界，不验证自我报告**：判定只读 `VerificationContext` 的观测（文件内容、变更集、命令结果），`modelClaim` 仅用于审计。
- **三态结论**：`passed` / `partial` / `failed`；`partial` 必带 `unmetItems`，`retryable` 恒 `false`。
- **一票否决**：`vetoes` 命中即 `failed`，不重试。
- **预算**：`maxTokens` / `maxElapsedMs` / `maxCost` 任一耗尽即 `failed`，且不评估任何 item。
- **完成状态机**：`completion_reported` 只进 `awaiting_verification`；`done` 只能由 Verifier 通过（无人门禁）或人工确认 Verifier 已通过产生。
- **RegressionSet**：把契约行为固化成可执行基线；期望不符即失败，不静默跳过。

## 用法

```ts
import { verifyContract, transition } from '@agent-desktop/verifier'

const result = verifyContract(contract, context)
let state = transition('running', { type: 'completion_reported' })
state = transition(state, { type: 'verification_completed', result, humanGate: contract.humanGate })
```

## 测试

```sh
pnpm test
```

覆盖：三态、否决、预算三维度、假成功（声称完成但工作区无改动）、`report_completion` 永不 `done`、人工门禁、终态不可变、非法迁移、RegressionSet 负向。
