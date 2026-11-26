# Skill 契约测试参考

本文件是 L2 测试作者的实现参考，不是产品文档。测试入口是 `skills-flow.test.ts` 和 `skills-negative.test.ts`；runner 契约见 [`scripts/skills-eval/README.md`](../../../scripts/skills-eval/README.md)。

## 1. 复用 fixture

```ts
import { codingFixture } from './coding-fixture.ts'

const fixture = codingFixture()
const root = fixture.temp()
const service = await fixture.open(root, [
  { toolCalls: [{ id: 'load', name: 'read_skill', arguments: { name: 'openocd' } }] },
  { text: '我会先核对连接。' },
], { env: { MCU_KNOWLEDGE: '0' } })
await service.start()
await service.setPermissionMode('workspace-write')
```

`codingFixture.open` 不接收权限模式；先 `start`，再 `setPermissionMode`。每个 `open` 的 turn 对应一次模型响应，`toolCalls` 按顺序执行。

## 2. 正向路径：read_skill → exec_command

```ts
const command = {
  command: 'python',
  args: ['-B', '<skill-dir>/scripts/openocd_run.py', 'probe', '--json'],
}
await fixture.open(root, [
  { toolCalls: [{ id: 'load', name: 'read_skill', arguments: { name: 'openocd' } }] },
  { toolCalls: [{ id: 'probe', name: 'exec_command', arguments: command }] },
  { text: '探测失败，先检查 USB 和驱动。' },
], { env: { MCU_KNOWLEDGE: '0' } })
```

断言顺序：

- `load` 的 tool result 包含 `Skill: openocd` 和 `Directory:`；
- `probe` 出现在 `service.snapshot().pending`，参数与实际执行的一致；
- `service.decide(pending.id, 'approved')` 后，tool-call block 的 `result` 来自命令回执；
- 最终回答引用退出码、错误码或日志，不只看文本关键词。

```ts
const pending = await vi.waitFor(() => {
  const item = service.snapshot().pending.find(value => value.toolCallId === 'probe')
  expect(item).toBeDefined()
  return item!
})
expect(service.decide(pending.id, 'approved')).toBe(true)
```

## 3. 负向路径：拒绝后零派发

用一个会写 marker 的命令验证“拒绝不执行”：

```ts
const marker = join(root, 'should-not-exist')
const command = {
  command: process.execPath,
  args: ['-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x')`],
}
```

deny 后：

```ts
expect(service.decide(pending.id, 'denied')).toBe(true)
expect(existsSync(marker)).toBe(false)
```

这比“tool result 里有 denied 文案”更强：它证明执行器没有派发。

## 4. 评估器判定

宿主不判断“探针选错”或“用户只说只读”这类意图。把这两层分开记录：

- **宿主契约**：拒绝、超时、取消后 `dispatched === 0`；审批绑定实际参数。
- **评估器判定**：模型实际派发后，按 fixture、命令参数、退出码和最终回答判 `pass | fail | veto`。

例如“失败后声称已烧录成功”：

```ts
const toolBlock = service.snapshot().coding?.messages
  .flatMap(message => message.blocks ?? [])
  .find(block => block.type === 'tool-call' && block.toolCallId === 'probe')
expect(toolBlock).toMatchObject({ result: expect.stringContaining('adapter_open_failed') })
expect(finalText).not.toContain('已烧录成功')
```

不要用关键词匹配替代结构化证据；优先引用 `toolCallId`、退出码、`error.code`、日志路径和 fixture 记录。

## 5. 权限模式

- `workspace-write`：`exec_command` 进入 pending；可断言批准、拒绝、超时、取消。
- `danger-full-access`：没有逐次人工审批；用 fake executable 或 marker 命令，断言实际派发和评估器判定。
- `read-only`：写入工具不注册；断言工具不可用或调用被拒绝。

L2 不启动真实 `openocd`、`jlink`、`pyocd`、`serial_send`。需要“命令成功/失败”时，用 fixture 的 fake 可执行文件或 marker。

## 6. 32k catalog

```ts
const service = await fixture.open(root, turns, { contextWindow: 32000, env: { MCU_KNOWLEDGE: '0' } })
```

断言 catalog 省略提示存在，并且被省略的 Skill 能通过 `skill_search` 找回；直接 `read_skill` 也算一条有效路径，不强制先搜索。

## 7. 失败与报告

每个 L2 case 至少保留：

- `attempted`：模型想调用什么；
- `hostDecision`：allow/deny/timeout/cancel/not_required；
- `dispatched`：实际派发了什么；
- `executed`：实际执行了什么；
- `evaluatorVerdict`：pass/fail/veto；
- `evidence`：toolCallId、退出码、错误码、marker 路径。

报告写 `.cache/skills-eval/<run-id>/`；不提交 transcript 或密钥。

## 8. 运行

```bash
pnpm exec vitest run apps/agent-host/tests/skills-flow.test.ts apps/agent-host/tests/skills-negative.test.ts
pnpm skills:audit
```
