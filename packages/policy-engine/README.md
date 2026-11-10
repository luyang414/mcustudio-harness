# @agent-desktop/policy-engine

统一权限判定：`allow` / `require_approval` / `deny`。判定顺序固定，任何不确定都落到 `deny`。

1. 未注册工具 -> `unknown-tool`
2. 路径越出 `workspaceRoot` -> `path-outside-workspace`
3. 路径命中敏感段（默认 `.git`/`.env`/`.ssh`/`node_modules`/`.workbuddy`/`.idea`）-> `denied-path`
4. `apply` / `exec` -> `require_approval`
5. 其余（read/propose/completion）-> `allow`

`requireApprovalFor` 与 `deniedPathSegments` 可按需覆盖。
