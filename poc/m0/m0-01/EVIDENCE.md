# M0-1 证据：非 Coding 场景不被默认行为束缚

- 日期：2026-11-10
- 输入：真实模型 `command-go/claude-sonnet-5-5`；三场景自定义工具集（research/document/coding）
- 产出：`scenarios.ts`、`interference.md`、`evidence/{research,document,coding,baseline}.events.jsonl`、`evidence/scenarios.json`、`evidence/baseline-system.txt`

## 命令与退出码

```text
pnpm exec tsx poc/m0/m0-01/scenarios.ts
PASS scenario research: completes with custom tools only (4661ms)
PASS scenario document: completes with custom tools only (6423ms)
PASS scenario coding: completes with custom tools only (4254ms)
PASS interference check: default system prompt is coding-oriented (1431ms)
RESULT PASS
exit=0
```

## 判据对应

- 三场景各只用自定义工具完成一个任务；产物通过**重新读文件**校验（`findings.md` / `doc.md` / `src/main.c`）。
- 没有"必须重写 Pi 内置工具才能跑通"的情况：Pi 源码 checkout 未改动。
- 工具集不含 `write/edit/bash`，模型侧 schema 同样不含。
- 干扰项与规避方式见 `interference.md`（5 项，均有实测依据）。

## 负向证据

- 中性 prompt 断言 `!payload.system.includes('coding assistant')`；默认 prompt 断言命中 `coding assistant`，两份证据同时存在（`baseline-system.txt`）。
- 若把 `write` 加回白名单，M0-4 的 schema 断言会 exit 1（同批次已验证）。

## 已知限制

- `document` 场景产物由 `doc_outline` + `doc_section` 拼接，未验证长文分段与引用一致性。
- 未覆盖带图片/表格的研究任务。
- 模型调用次数为单次采样，未做多次统计。
