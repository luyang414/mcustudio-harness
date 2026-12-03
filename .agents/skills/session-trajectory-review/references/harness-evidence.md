# McuStudio Harness 证据说明

以下相对路径属于被分析会话对应的 Harness checkout。先确认源格式和版本，再使用该 checkout 的脚本和文档。轨迹可以跨版本分析，字段缺失时按缺失处理。

## 选择输入

| 输入 | 用途 |
| --- | --- |
| 桌面导出 ZIP | 优先读取 `session.jsonl`。用 `conversation.md` 导航和核对用户可见呈现，用 `session.json` 核对会话及模型元数据。导出实现位于 `apps/desktop/src/session-export.ts`。独立语义事件需要另外提供。 |
| Pi 原始日志加本会话语义事件 | 用消息取得参数和结果，用 `turn.*`、`model.attempt.*`、`tool.call` 和 `tool.result` 跟踪时序和状态，按可用的 `runId`、`attemptId`、`toolCallId` 关联。原始 JSONL 有分支时，循已知 leaf 的 `parentId` 回溯。无法确定 leaf 时，只对可确认的分支范围下结论。 |
| DSH 原始事件 | 用 DSH 事件序号、调用 ID 和关联的 turn／step。保留该格式的采样和计数口径。 |
| `skills:eval` 产物 | 对齐 `manifest.json`、同一 `caseId + trial` 的 `reports/*.json`、`transcripts/*.jsonl` 和对应 case。L3d 的 `prefix` 是预置历史。先从本轮调用数和执行证据中剥离前缀，再核对报告。 |
| 只有 Markdown 或聊天摘录 | 可核对可见内容与声明。缺少的调用派发、完整参数、Skill 当时的可见性、用量和耗时保持未知。 |

读取 ZIP 时只提取所需条目，限制读取量并记录缺失或截断。保留源行号或事件 ID；必要时按行读取及检查记录连续性，避免只用文本匹配判断一个步骤是否发生。

## 对照 Skill 与执行证据

- `coding-context-sources` 内的 `skills.entries` 可说明那次目录快照的可见项。`skill_search` 结果是候选列表。成功的 `read_skill` 结果用 `details.kind` 区分 `skill-body` 和 `skill-reference`，用 `fullBody`、`truncated`、`version` 核对范围和版本。正文分页时按实际返回范围逐步核对。宿主验证过的显式展开和 `coding-skill-loaded` 也能证明加载；单独的历史加载记录不能证明压缩后的正文仍可见。源码入口为 `packages/runtime-pi/src/coding-resources.ts` 与 `packages/runtime-pi/src/skill-carryover.ts`。
- 优先使用轨迹保留的正文、已校验的同版本副本或当时的 case 契约。区分真实 Skill 规则、用例额外约束和评估器判分。读出 `expect.entry.beforeMode`、`anyOf`、`optional` 和 `verifier.when` 的条件，再对照那一 trial 的 `attempted`、`hostDecision`、`dispatched`、`executed` 与原生结果。把未派发的命令尝试报告为尝试。需要比较多个 trial 时再使用 `skills:eval:compare`，并核对版本、模型和条件的可比性。
- 查找重复时先看本轮内的相同工具和有效参数，再看同一路径、查询范围、第几页、返回状态和内容。使用实际 `nextOffset` 判断续读。相同命令从未启动到成功执行，或在文件、目标、环境状态改变后执行，分别评估前因与新增证据。重试多次都命中同一拒绝且条件未变时，应定位第一次清楚给出拒绝原因的回执。

## 使用现有轨迹分析器

在拥有该脚本及依赖的 Harness checkout 内，用实际路径替换示例参数。标准输出为汇总 JSON。

```powershell
$trajectoryScript = Join-Path 'scripts' 'analyze-coding-trajectory.ts'
pnpm exec tsx $trajectoryScript --format pi --input "D:/exports/session.jsonl"
```

有同一会话的 Pi 语义事件时加 `--events "D:/exports/events.jsonl"`。输入为 DSH 原始记录时使用 `--format dsh`。源码的大小上限为 64 MiB，先确认输入完整；`incompleteTail` 只反映尾部形态，不能覆盖中部坏行、错误格式或分支歧义。汇总计数是定位线索，`repeatedReadWindows` 只识别 `read`／`read_file` 的参数窗口。全文件统计可能包含其他轮次与预置历史，具体发现仍要回到所选分支和原始事件。没有脚本或相应格式时，用可用材料逐段复核即可。
