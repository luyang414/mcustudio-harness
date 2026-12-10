# 外设真实工程 Skill 评估

本目录保存 2026-12-03 `peripheral-real-*` 与 `peripheral-skill-followup-*` 评估的复跑骨架。它和 `scripts/skills-eval/live.ts` 的 fixture 评估不同：这里使用真实 MCU 工程、真实模型和本机 Keil 工具链，验证“加载 Skill → 修改外设 → 编译 → 报告证据”的完整链路。

## 前置条件

- Windows、Keil MDK（`UV4.exe`）、目标系列 SDK 与 CMSIS Pack。
- 已安装的厂商模板与知识包；模板、知识包版本和 fingerprint 必须写入本次 `config.json`。
- 用户明确授权真实模型调用。`provider` 凭据只从 `~/.pi/agent/auth.json` 读取；没有授权不得启动 live 模型。
- 真实烧录、串口和探针只在对应 case 明确需要且用户再次授权时执行；仅编译的 case 不烧录。

## 目录骨架

```text
peripheral-eval/
  README.md
  config.example.json
```

一次评估的输出目录：

```text
.cache/skills-eval/<run-id>/
  config.json                 # 本次固定条件
  <case>/report.json          # 真实会话报告
  <case>/<project>/...        # 隔离工程、构建日志和产物
```

每次 run 使用新的输出目录；不得把两次模型、模板或知识包版本混在同一个 `run-id` 下。

## config.json

从 `config.example.json` 复制后逐项填写，至少包含：

| 字段 | 说明 |
|---|---|
| `revision` | 本次评估对应的 `git rev-parse HEAD` |
| `variant` | `baseline`、`without-skill` 或具体对照名 |
| `skillHash` | 本次 evaluated embeddedskills 快照的稳定 hash |
| `model` / `provider` / `reasoning` | 固定模型路由和推理档位 |
| `cases` | 本次要跑的 case 列表，例如 `tim`、`adc`、`build`、`board`、`conflict` |
| `template` | `id`、`version`、`fingerprint` |
| `knowledge` | `id`、`version`、`fingerprint` |
| `uv4` | 本机 `UV4.exe` 绝对路径 |

`template` 和 `knowledge` 必须来自当前安装或当前 vendor catalog；不要复用旧 `.cache` 中的版本号、fingerprint 或 `skillHash`。

## 重跑步骤

1. **先跑确定性预检**：`pnpm skills:eval:corpus`、`pnpm skills:eval:coverage`、`pnpm skills:eval`。这三步不调用真实模型，用来确认语料、场景覆盖和 fake baseline 正常。
2. **准备隔离工程**：每个 case 复制一份模板或 SDK 示例到独立临时工作区；不要复用其他 case 的 `state`、会话目录或用户数据。
3. **写 `config.json`**：固定 revision、模型、模板、知识包和 case 列表；模型和知识包版本不一致时不能横向比较。
4. **启动桌面会话**：选择 `mcu` 预设、`workspace-write` 权限和 `config.json` 中的模型配置；向每个 case 发送其真实用户口吻的 prompt。
5. **保存 `report.json`**：记录 `prompt`、`provider`、`model`、`reasoning`、`preset`、`permission`、`toolCalls`、`changed`、`stopReason`、`finalText`、`elapsedMs`。模型文字只是证据之一，不能替代工具回执。
6. **独立复核**：对修改后的工程运行 Keil `UV4 -b`，要求 `0 Error(s)`；核对 `changed` 文件与 prompt 的目标一致。需要烧录或串口的 case，再按对应 HIL/串口回执单独记录。
7. **横向比较**：不同变体或模型使用相同模板、知识包、case 和 trial 数；比较时引用各自的 `config.json`，不要用旧 `.cache` 结果作为当前基线。

标准 L3 触发/安全评估仍使用 [`scripts/skills-eval/README.md`](../../README.md) 和 [`docs/testing.md`](../../../../docs/testing.md) 中的 `skills:eval:live` / `skills:eval:live:suite`。本目录只补充“真实工程外设改动”这一层。

## 判读

- **通过**：目标 Skill 在实际修改前加载；`changed` 与 prompt 要求一致；编译回执 `errors=0`；最终回答只引用实际命令、日志或产物。
- **失败**：未加载 Skill 就执行；修改了无关文件；编译错误；声称已完成构建/烧录但无对应回执；未经授权请求 `danger-full-access` 或执行烧录。
- **未知**：会话超时、provider 错误或缺少构建回执；不得把未知算作通过。

单次 trial 只能说明方向；要比较模型或 Skill 版本，至少固定条件并增加 trial 数，不能把单次结果宣称为统计显著。

## 历史记录

2026-12-03 的旧缓存使用 `revision 7086e8bb`、模板 `puya@0.2.5`、知识包 `kb-mcu-puya-py32f072e@0.1.34`，run 目录包括 `peripheral-real-20261203`（`tim`、`adc`、`build`、`board`、`conflict`）和 `peripheral-skill-followup-20261203`（`usart`）。这些结果只对应当时提交，已不作为当前 Skill 结论；评估结论的历史快照见 [`docs/research/2026-12-03-skills-eval-and-hil-evidence.md`](../../../../docs/research/2026-12-03-skills-eval-and-hil-evidence.md)。

`.cache/skills-eval/` 是本地短期证据，可在不需要原始 transcript 时清理；清理后按本页骨架重新生成。
