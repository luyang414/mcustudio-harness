# @agent-desktop/tool-registry

工具元数据注册表：名称、种类、描述。策略层据此决定放行/审批/拒绝，Pi 侧工具定义由 `runtime-pi` 适配。

- 名称规则 `^[a-z][a-z0-9_]*$`；重名、空描述、非法名直接抛错。
- `kindOf(name)` 未注册返回 `unknown`，策略层必须拒绝（fail-closed）。
- `defaultToolRegistry()` 提供 8 个内置描述：read/grep/find/ls、propose_edit、apply_edit、exec_command、report_completion。
