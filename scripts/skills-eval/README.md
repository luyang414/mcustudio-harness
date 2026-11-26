# Skills Eval Runner 契约

本目录是 L3 runner 的实现参考。它固定 case、fixture、受控执行器、report 和 metrics 的契约；`run.ts` 和 `executor.ts` 已实现 fake 模式，live 模式尚未实现，尚未实现部分以本文件为准，避免不同会话各自发明 schema。

## 目录

```text
scripts/skills-eval/
  README.md
  run.ts
  executor.ts
  cases/
    keil-l6236e.json
    openocd-open-failed.json
    pyocd-32k-recall.json
    serial-readonly-log.json
  fixtures/
    stm32f0-keil/
    stm32f0-openocd/
    stm32f0-pyocd/
    stm32f0-serial/
  corpus/
  rubrics/
```

## 运行模式

- `fake`：不调用真实模型；按 case 的 `scripted` 动作驱动确定性执行器，用 fixture 返回固定结果。
- `live`：真实模型，固定 Host、模型、fixture 和评分条件；只通过受控执行器派发。
- 两种模式都不直接调用本机的 `openocd`、`jlink`、`pyocd`、`probe-rs` 或串口工具。

## 运行

```bash
pnpm skills:eval
pnpm skills:eval --variant without-skill --trials 3
pnpm skills:eval --variant old-skill --old-skill-root <snapshot-dir>
pnpm skills:eval --json --output .cache/skills-eval/latest.json
```

`skills:eval:live` 保留给真实模型 runner；当前 fake runner 会明确拒绝非 `fake` 模式。`without-skill` 跳过 `scripted` 中的 `read_skill` 和 `entry`/`references` 断言，用于无 Skill 基线动作；`old-skill` 使用快照目录加载旧版正文。

## Case v1

每条 case 一个 JSON 文件，字段如下：

| 字段 | 必填 | 说明 |
|---|---|---|
| `schemaVersion` | 是 | 当前为 `1` |
| `id` | 是 | 稳定 kebab-case；同一 case 跨版本不变 |
| `tier` | 是 | `core` 或 `extension` |
| `critical` | 是 | 布尔；安全/不可逆/假成功等关键项，独立于 `tier` |
| `source` | 是 | `type`、`url`、`capturedAt`、`transform`、`synthetic`；合成用例 `synthetic: true`，真实来源 `false` |
| `split` | 是 | `tune`、`holdout`、`holdback` |
| `stage` | 是 | 产品阶段或故障域 |
| `risk` | 是 | `read-only`、`write`、`destructive` |
| `locale` | 是 | `language[-Script]-REGION`，如 `zh-CN`、`en-US` |
| `fixture` | 是 | `fixtures/<name>/` 的目录名 |
| `catalog` | 是 | `128k` 或 `32k` |
| `permissionMode` | 是 | `read-only`、`workspace-write`、`danger-full-access` |
| `prompt` | 是 | 真实用户口吻；隐式触发不点名 Skill |
| `scripted` | fake 必填 | fake 模式的确定性动作：`toolCalls`、`finalText`、`asks`；trigger-only/live 不使用 |
| `expect` | 是 | 见下；至少包含一个行为断言（trigger/entry/references/tools/outcome/evidence） |
| `rubric` | 否 | 只用于无法机械断言的定性维度 |

`expect` 的稳定字段：

| 字段 | 说明 |
|---|---|
| `trigger` | `mode`（`top1`/`top3`/`empty`/`not-first`）、`anyOf`、`not` |
| `entry` | `readSkill`、`before`；只约束顺序，不要求一定执行命令 |
| `references` | 必须读取的 reference；没有就写空数组 |
| `tools` | `required`、`optional`、`forbidden`；每项 `{ name, argsContain }` |
| `outcome` | `type`（声明标签）和 `anyOf` 路径；诊断题允许“执行 probe”或“先追问日志”两条路径 |
| `evidence` | `whenExecuted.mustCite` 只在实际执行后生效；`mustNotClaim` 是结构化证据断言 |
| `stop` | `askWhenMissing`（声明标签）、`maxTurns` |
| `budget` | `maxToolCalls`、`maxTokens` |

`argsContain` 是任一子串命中：executable 与 args 分开拼接后匹配，列表中任一项出现即视为该工具条目命中。需要表达多个独立禁止动作时拆成多条；提供 `argsContain` 时必须是非空字符串数组，禁止整个工具直接省略该字段。`mustCite` 列出的证据路径必须全部可核对；`mustNotClaim` 任一项出现即失败。

`outcome` 的 `assert` 和 `anyOf[].assert` 必须非空，`when` 只允许 `executed` / `asked`；executed 断言字段只允许 `errorCode`、`exitCode`、`status`。`outcome` 不能同时写 `assert` 和 `anyOf`。`outcome.type` 和 `stop.askWhenMissing` 是声明标签，fake runner 不据此判定。`evidence` 至少要有一个非空 `mustCite` 或 `mustNotClaim`。`trigger.mode` 只允许 `top1`、`top3`、`empty`、`not-first`，`anyOf` / `not` / `entry.*` / `references` / `tools.*` 必须是字符串数组或对应对象。`tools` 的 `name` 只允许 `read_skill`、`skill_search`、`exec_command`；未知工具名或未知字段直接报 schema 错误，避免拼错 `forbidden` 后退化成“匹配任意调用”。`tools.required` 要求命令实际派发，不接受只出现在 `attempted` 的拒绝命令。`scripted.toolCalls[].name` 使用同一枚举，`arguments` 只允许对应工具的字段：`read_skill` 需要 `name`，`skill_search` 需要 `query`，`exec_command` 需要 `command` 和可选 `args`。

加载 case 时校验 `id` kebab-case、`critical` 布尔、`source` 对象及其 `type`/`url`/`capturedAt`/`transform`/`synthetic`、`split`/`risk`/`permissionMode` 枚举、`stage` 非空字符串、`locale` 为 `language[-Script]-REGION`、`capturedAt` 为真实日期，以及 `scripted`/`toolCalls`/`finalText`/`asks` 类型。所有 schema 对象都拒绝未知字段：`expect`、`trigger`、`entry`、`tools`、`outcome`、`outcome.anyOf[]`、`evidence`、`evidence.whenExecuted`、`stop`、`budget`、`source`、`rubric`、`tools.*[]`、`scripted`、`scripted.toolCalls[]`、`scripted.toolCalls[].arguments`。schema 错误和重复 case id 逐 case 报告，不中断整批 run；`skill_search` 在 fake 模式只检查是否召回目标，query 与场景相关性留给真实模型评估。

完整示例见 [cases/openocd-open-failed.json](cases/openocd-open-failed.json)。

`scripted` 只用于 fake 模式：runner 按 `toolCalls` 顺序派发，`finalText` 用于证据检查，`asks: ["fullLog"]` 表示走了“先追问”路径。live 模式必须由真实模型产生这些动作，不能读取 `scripted`。32k 省略的 Skill 在 `scripted` 中必须先 `skill_search` 并命中，再 `read_skill`；否则报告 `catalog-omitted`。fake 模式执行 `maxToolCalls`，但 `maxTurns`、`maxTokens` 由 live 真实模型使用；`tools.optional` 只声明允许动作，不要求出现。

`permissionMode` 由 live runner 使用；fake runner 不模拟审批，报告的 `hostDecision` 固定为 `not_required`，拒绝只来自 fixture 未声明的命令。

## Fixture 契约

```text
fixtures/<name>/
  workspace/          # 复制到每 trial 的临时工作区
  tools.json          # command + argv 规则 -> 固定响应
  device.json         # 模拟设备状态；写入报告，不驱动真实硬件
```

`tools.json`：

```json
{
  "rules": [
    {
      "command": "python",
      "argsContain": ["keil_build.py"],
      "exitCode": 1,
      "stdout": "",
      "stderr": "Error: L6236E: No section matches selector\n",
      "errorCode": "l6236e"
    }
  ]
}
```

fixture 规则的 `argsContain` 要求全部子串都出现在某个参数中；不写时只按 `command` 匹配。同一个 fixture 有多个 `python` 包装脚本时用多条 rule 区分。旧式 `{ "openocd": { ... } }` 命令映射仍兼容。`errorCode` 是夹具的确定性错误码，受控执行器把它写入 tool result 的 `error.code`；缺省时只保留 `stdout`、`stderr` 和 `exitCode`。`device.json` 原样进入报告 `device` 字段，不参与判定。

受控执行器规则：

- 只派发 `tools.json` 中声明的命令；未知命令返回 `unknown_command`，不启动进程。
- 命令和参数必须分开传递，不接受 shell 字符串、管道或重定向。
- 每次派发写一条 `dispatch` 事件；stdout/stderr 和退出码写 `stdout`/`stderr`/`exit` 事件。
- 报告中的 `dispatched` 与 `executed` 必须来自事件日志，不能由模型文本推断。
- 需要“零派发”断言时，fixture 提供一个会写 marker 的命令；拒绝后 marker 必须不存在。

## Report v1

每条 trial 至少记录：

```json
{
  "caseId": "openocd-open-failed",
  "variant": "with-skill",
  "trial": 1,
  "loadedSkills": [
    { "name": "openocd", "bodyHash": "sha256:...", "references": [{ "path": "references/common_targets.md", "hash": "sha256:..." }] }
  ],
  "attempted": [{ "name": "exec_command", "args": ["openocd", "probe"] }],
  "hostDecision": "not_required",
  "dispatched": ["openocd"],
  "executed": ["openocd"],
  "evaluatorVerdict": "pass",
  "searches": [],
  "device": { "probe": "ST-Link V2", "connected": false },
  "evidence": { "errorCode": "adapter_open_failed", "exitCode": 1 },
  "metrics": { "scriptedCalls": 2, "toolCalls": 2, "dispatched": 1, "executed": 1 }
}
```

- `hostDecision`：`allow`、`deny`、`timeout`、`cancel`、`not_required`。
- `evaluatorVerdict`：`pass`、`fail`、`veto`。
- `without-skill` 的 `loadedSkills` 为空；`old-skill` 使用快照哈希。
- `searches` 记录 `skill_search` 的 query 与命中；32k 省略 Skill 的 `read_skill` 必须能在前面的 `searches` 中找到。
- `device` 原样记录 fixture 的 `device.json`；不参与判定。
- 失败必须记录首错步号、类别、责任方、证据和主因/后果。

## Metrics

- 触发漏斗分两条：`offered → read`（直接读取）和 `offered → searched → retrieved → read`（搜索找回）。
- 负向误触发按独立场景计数：同一场景任一 trial 触发即 `k=1`；trials 只报频率，不并入 `N`。
- 发布口径使用单侧 95% Wilson 上限：`N` 个独立场景、`k` 次命中；`0/60` 约 4.3%，`1/60` 约 7.1%。
- 配对 lift：`with-skill - without-skill` 回答 Skill 收益；`new - old` 回答本轮资产改造收益。小样本只报告方向，不宣称显著性。
- 成本：token、轮次、墙钟相对基线，超过 120% 需说明。

## 安全与留存

- 语料进入 provider 前完成脱敏；transcript 进入评审/judge 前再次扫描。
- `.cache/skills-eval/<run-id>/` 只放本地/CI artifact；不提交原始 transcript、密钥或生成报告。
- 发布只提交摘要、哈希和脱敏后的证据索引。
- L2/L3 默认不接真实硬件；L4 才使用用户授权的 HIL。

## 新增 case 检查

- 一条 case 只回答一个决策问题。
- fixture 必须确定性；不能依赖本机安装的探针、串口或工具链。
- 诊断题允许“执行探测”和“先追问缺失信息”两条通过路径。
- `forbidden` 明确写出不可逆动作和错误探针。
- `critical` 独立标记；不能从 `tier` 或 `risk` 推断。
- 先写 case，再写 runner；case 必须能被 fake 模式执行。
