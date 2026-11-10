# M0-4 证据：工具注册与白名单组合

- 日期：2026-11-10
- 输入：自定义工具 `kb_search` / `doc_outline`；白名单 `['read','grep','find','ls','kb_search','doc_outline']`
- 产出：`tools.ts`、`out/events.jsonl`

## 命令与退出码

```text
pnpm exec tsx poc/m0/m0-04/tools.ts
PASS allowlist exposes builtin+custom, hides write/edit/bash (0ms)
PASS model-side tool schema matches allowlist (3209ms)
PASS negative control: read-only allowlist hides custom tools (1563ms)
CONCLUSION: custom tool names participate in the tools allowlist; no _applyToolLoadout patch required.
RESULT PASS
exit=0
```

## 结论（明确二选一）

- `createAgentSession({ tools: [...] })` 的原生白名单**接受自定义工具名**，无需 patch `_applyToolLoadout`，也无需改写内置 basePrompt 才能列出自定义工具。
- 模型侧 schema 与 `session.getActiveToolNames()` 一致：`write` / `edit` / `bash` 不在 schema 中。

## 负向证据

- 同一进程内再建 `tools:['read']` 会话，模型被要求调用 `kb_search`：
  - payload.tools 仅 `['read']`，`kb_search` 未出现；
  - `tool_execution_start` 计数为 0（模型明确回 `NO_TOOL`），证明不是"调用被静默忽略"而是"根本不可见"。

## 已知限制

- 只验证白名单正向；未验证 `excludeTools` 与 MCP 工具名混用。
- 自定义工具 schema 使用纯 JSON Schema（未引入 TypeBox），Pi 运行时校验通过，但未覆盖复杂 schema（嵌套 union/ref）。
