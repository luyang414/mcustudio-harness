# M0-0 证据：离线 harness + 真实模型接入

- 日期：2026-11-10
- 基线：`e7af573`（PoC 分支即 `main`）
- 输入：`@earendil-works/pi-coding-agent@1.5.0`（npm，与本地源码 `2a32a605` 同版本号）；Command Go Anthropic Messages 端点
- 产出：`harness/{env,provider,session,recorder,capture,assert}.ts`、`harness/smoke.ts`

## 命令与退出码

```text
pnpm exec tsx poc/m0/harness/smoke.ts
PASS real-model tool call (4041ms)
events=27 types=agent_start|turn_start|message_start|message_end|message_update|tool_execution_start|tool_execution_end|turn_end|agent_end|agent_settled
RESULT PASS
exit=0
```

- 真实模型：`command-go/claude-sonnet-5-5`，未使用 mock。
- 事件写入 `poc/m0/harness/out/smoke.events.jsonl`，`seq` 单调，`prevHash` 前向链。

## 负向证据

- 首轮以 `https://api.commandcode.ai/provider/v1` 作 baseUrl 时，Pi 追加 `/v1/messages` 得到 404，`message_end.stopReason=error`、`errorMessage="404 ..."`，脚本 exit 1。
- 修正为 `https://api.commandcode.ai/provider` 后同一脚本 exit 0 —— 说明错误不会被 harness 吞掉。

## 已知限制

- API key 只存在 `.env`（gitignored）；`.env.example` 只留占位符。
- `reasoning:false`、`thinkingLevel:'off'`，未验证 thinking 档位。
- 使用 npm 1.5.0 而非本地源码构建产物；`dist` 为空，若后续需要源码级行为对齐需另建构建基线。
