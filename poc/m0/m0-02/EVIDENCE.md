# M0-2 证据：systemPrompt override 后前缀字节稳定

- 日期：2026-11-10
- 输入：固定 systemPrompt（三行，含 `PREFIX_OK` 标记）；两次独立 session（`m0-02-a` / `m0-02-b`），同 cwd
- 产出：`prefix.ts`、`out/prefix-a.txt`、`out/prefix-b.txt`、`out/prefix.sha256`

## 命令与退出码

```text
pnpm exec tsx poc/m0/m0-02/prefix.ts
PASS two sessions produce identical prefix bytes (4587ms)
PASS negative control: inject timestamp into prefix -> hash differs (1994ms)
prefixHash=e56fbbe63065347aedf72fb7bb21fb425a3ec9a6f1e23b5c21b2770e38a650d0
RESULT PASS
exit=0
```

- 比较对象：`before_provider_request` 实际 payload 的 `system` + `tools` + 首条 user 文本，序列化后 sha256。
- 两次运行字节完全一致（`prefix-a.txt` 与 `prefix-b.txt` 相同）。

## 负向证据

- 第三次运行在 systemPrompt 追加 `Session started at <ISO 时间>`，prefixHash 与基线不同，脚本使负向步骤通过（说明检测有效）。
- 若两次运行出现漂移，`assert(a === b)` 会 exit 1。

## 已知限制

- 仅在"同一安装路径 + 同 cwd + 关闭 skills/extensions/context files"下验证；跨机器路径变化（`node_modules` 路径进入 docs 段）会改变前缀。
- 未验证压缩触发后前缀是否稳定（M0-3 只验阈值可配）。
