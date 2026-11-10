# M0-10 证据：最小受限执行器

- 日期：2026-11-10
- 输入：`spawn`（`shell:false`）+ 命令 allowlist（仅 `node`）+ 路径白名单 + 内联求值禁用 + 输出上限 4 KiB + 超时 1500ms + 最小 env
- 产出：`exec.ts`、`evidence/exec-matrix.json`

## 命令与退出码

```text
pnpm exec tsx poc/m0/m0-10/exec.ts
PASS allowed command runs inside workspace (46ms)
PASS reject: non-allowlisted command (0ms)
PASS reject: path traversal (0ms)
PASS reject: absolute path outside workspace (0ms)
PASS reject: inline eval (0ms)
PASS reject: shell metacharacter (0ms)
PASS timeout kills the child (1516ms)
PASS output is capped (50ms)
PASS negative control: disabling the guard executes a non-allowlisted command (367ms)
RESULT PASS
exit=0
```

## 拒绝矩阵

| 用例 | 结果 | 证据 |
|---|---|---|
| `node scripts/hello.js` | 执行，exit 0，stdout 命中 `hello from sandbox` | `exec-matrix.json` |
| `powershell -Command ...` | 拒绝：不在 allowlist | 同上 |
| `node ../../evil.js` | 拒绝：路径穿越 | 同上 |
| `node <repo>/package.json` | 拒绝：工作区外绝对路径 | 同上 |
| `node -e "..."` | 拒绝：内联求值 | 同上 |
| `node scripts/hello.js;calc` | 拒绝：shell 元字符 | 同上 |
| `node scripts/sleep.js` | 1500ms 超时 → SIGKILL | 同上 |
| `node scripts/flood.js` | stdout 截断到 4096 字节并标记 `truncated` | 同上 |

## 负向证据

- 关闭 allowlist 与路径守卫后，`powershell -Command Write-Output PWNED` 正常执行（exit 0，stdout=PWNED）。
  证明前面的拒绝来自策略层，而不是命令本身跑不起来。

## 已知限制

- **策略层不是沙箱**：allowlist 内的 `node scripts/x.js` 仍可读写任意路径；真正隔离依赖 M0-B 的受限令牌 + ACL。
- 未做 argv 级别的命令解析（如 `node --require` 加载外部模块）。
- 未验证 stdin、环境变量泄密、子进程树（孙进程）清理；当前只 kill 直接子进程。
