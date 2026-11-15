# `fix/preference-scope` 本地代码审查与修复报告

> 状态：历史快照，仅作历史参考，不构成当前需求或工程依据。

审查对象是本地分支 `fix/preference-scope` 相对基线 `52a44f5c7892b0a81df48ab025c0f846b5683424` 的未提交工作树，结合本轮逐项源码复核和外部审查意见。工作树原有改动覆盖 Coding 主流程、DSH、工作区、多会话、权限、模型、队列、导出与生命周期等多个功能面；用户已授权继续修复。本报告不是人工批准、合并许可或远端状态说明。

## 结论

已修复并验证 R1–R3 阻断缺陷及 R5–R10 重要问题；R4 已修复并发操作和中间快照，但底层队列替换仍不是事务。最终全量单测通过 112 个文件、989 项，完整可控 provider 桌面 E2E 通过 35/35；静态检查与构建通过。自定义端点设置已补中英文 HTTP 明文密钥提示。当前可继续本地试用；队列恢复限制、外部真实模型及安装包未复验范围见后文。本报告不作合并批准。

## 阻断项状态

| 编号 | 发现 | 状态与证据 |
|---|---|---|
| R1 | 运行中降低权限没有立即停止旧权限轮次 | **已修复。** 降权取消当前 Pi 轮次并撤销待审批调用；升权不会扩大当前轮次能力。`coding-permission-scope.test.ts` 覆盖运行中降权、恢复和持久化；`dsh-running-conversation.spec.ts` 覆盖回复中切换并续聊。 |
| R2 | 首次保存 API Key 后无法在当前 Host 启用模型 | **已修复。** 保存凭据后 idle Host 自动打开当前会话；`coding-model-scope.test.ts` 覆盖首次配置。 |
| R3 | Windows 队列 Dock E2E 失败 | **已修复。** 测试以文件闸门保持真实 Host 轮次运行，避免按固定延时猜测轮次状态。本轮真实 Electron `dsh-queue-dock.spec.ts` 通过（1/1）。 |

## 重要问题状态

| 编号 | 发现 | 状态与证据 |
|---|---|---|
| R4 | 队列更新通过清空再逐项重建，操作中间态和失败回滚风险 | **部分修复，保留限制。** Host 串行化队列操作；重建期间不发布 Pi `queue_update` 中间状态，结束后从 Pi 公开的队列读取方法取得实际队列，不按预期文本伪造成功或恢复。`coding-queue.test.ts` 覆盖编辑、删除、插话、并发操作、订阅者只见完整状态及提示词模板展开。Pi API 没有原子替换接口；清空后重建与回滚都失败时仍可能只恢复部分队列。 |
| R5 | 长队列正文导致快照 ID 超过协议上限 | **已修复。** 队列 ID 使用通道、重复序号与固定长度摘要，不含正文；长消息协议回归验证 ID 有界且快照可解析。 |
| R6 | `queueError` 被 Host 结果解析丢弃 | **已修复。** 协议保留合法错误码并拒绝未知码；`frames.test.ts` 有正向与负向用例。 |
| R7 | 候选工作区失败时可能释放现有 Host | **已修复。** 只有候选会话达到 `ready` 才替换；失败、超时或带原因的 idle 会释放候选并保留旧 Host。`workspace-host.test.ts` 覆盖失败与成功路径。 |
| R8 | 旧工作区完全权限迁移提示无 UI 消费者 | **已修复。** Renderer boot 层显示一次性迁移提示；队列 Dock Electron 测试实际断言提示可见。 |
| R9 | CDP 脚本依赖落入 Git 通用 `lib/` 忽略规则 | **已修复。** `.gitignore` 明确允许 `scripts/lib/cdp-driver.mjs`；驱动在当前工作树存在且可供脚本导入。 |
| R10 | 导出会话元数据带出绝对工作区路径和原始模型 URL | **已修复。** `session-export.ts` 只导出公开会话字段，不包含 `workspaceRoot`、`baseUrl` 或凭据；`session-export.test.ts` 覆盖 URL 凭据、query、工作区路径与其他会话信息不泄漏。 |

## 外部审查意见复核

- 原报告 C1/C2、M1/M2/M3/M5/M6 分别与 R6/R5/R8/R7/R10/协议覆盖/安装包快照断言对应，均已修复或补测。安装包 E2E 再次检查真实 renderer view 不包含 API Key 占位值。
- 原报告 C3 已通过 `.gitignore` 例外解决；CDP 驱动已存在于工作树。探索脚本是否应随本分支提交属于范围治理，不影响当前可运行性。
- 原报告 C4 的 Node 22 环境不符合仓库 Node `>=24` 要求。本机 Node 为 `v24.22.1`；最终完整 `pnpm test` 通过，不把旧环境失败记作当前代码失败。
- 大量改动超出分支名所示偏好范围，但此前用户已明确要求修复多个 DSH 能力。本轮不将已授权功能范围误判为代码缺陷；是否按主题拆分提交留给后续交付决策。
- 原 M7：自定义 OpenAI 兼容端点探测会向用户输入的地址发送用户输入的 API Key。这是显式配置与探测行为，不单独认定为漏洞。设置页已补中英文提示：HTTP 会明文传输 API Key，建议使用 HTTPS 或可信本机端点；实际字典导出测试先失败后通过。保留自定义网关与本地服务能力，没有新增固定主机白名单。

## 原始需求对应验证

| 用户需求 | 当前实现与验证 |
|---|---|
| 添加工作区时页面闪烁 | 候选 Host 就绪后统一替换视图，失败保留旧 Host；Host 替换回归与工作区历史 Electron 用例通过。 |
| 产品名改为 McuStudio Harness，去掉标准模式入口 | 本地品牌转换覆盖实际导出的八语言字典；品牌、会话 chrome 与 composer Electron 用例通过，单 Agent Coding 不再展示 Agent preset 选择器。 |
| 模型正文与工具显示不连续 | 以 Pi 消息和工具真实时间投影消息、轨迹及统计；运行中会话用例核对重载前后的连续区间，消息协议用例核对流式工具顺序。 |
| 会话权限持久化，完全权限仍反复审批 | 会话权限独立持久化，完全权限在风险确认后生效；当前轮次升权不扩大已装配工具，后续轮次直接执行。运行中权限 Electron 用例覆盖恢复后完全权限命令无逐次审批。 |
| 回复期间继续发送、steer 与 follow-up | 使用 Pi 原队列通道，支持队列编辑、删除与插话；运行中消息及 Dock Electron 用例实际核对送达顺序和已删除消息不进入历史。 |
| 工作区更多菜单增加删除、重命名 | 活动与非活动工作区菜单均提供动作，重命名持久化；删除仅移除登记、目录及会话日志保留。工作区操作 Electron 用例通过。 |

## 验证记录

- **全量单测：** `pnpm test` 最终通过 112 个文件、989 项；包括新增协议、模板展开、队列、权限、首配模型、工作区替换和导出负向回归。
- **静态与来源：** `pnpm lint`、`pnpm typecheck`、`pnpm verify:docs`（23 public files）、`pnpm verify:boundaries`（615 modules）、`pnpm verify:workspace-deps`、`pnpm verify:vendor`（16 entries）、`pnpm verify:secrets`（1770 working-tree files）均退出 0。最终队列修改后定向 lint、测试类型检查和构建再次通过。
- **构建与冒烟：** `pnpm build`、`pnpm desktop:dsh:build`（57 modules）及 `pnpm desktop:dsh:smoke` 通过。源码来源 hash 门禁曾发现既有本地设置组件哈希陈旧，核对源码并同步本地哈希后重建通过。
- **完整可控 provider 桌面 E2E：** `pnpm exec playwright test --config apps/desktop/e2e/playwright.config.ts --grep-invert "Command Go DeepSeek" --reporter=line`，35/35 通过（11.2 分钟）；没有跳过或失败。最后一次队列实际镜像修正后，单独复验 `dsh-queue-dock.spec.ts`，1/1 通过（13.7 秒）。
- **工作区原有测试夹具问题：** typecheck 首次发现 prompt-template 的工具返回缺少 `details` 以及 `main.ts` 缺少 `isAbsolute` 导入；当前源码已具备这两个字段，重新完整 typecheck 通过。全量单测不替代类型检查。
- **未复验：** 三个显式真实 Command Go live 场景（双技术栈及历史路径缺陷）、Windows 安装包 `test:e2e:packaged` 和 CDP 直连脚本。此前 live 上下文容量失败的启动参数已修正，但没有新执行证据；安装包 API Key 不进入 renderer 快照的断言已恢复，同样不宣称已运行通过。

## 剩余事项

1. 队列更新依赖 Pi 的清空与重投 API；操作失败后的恢复仍是 best-effort。
2. 已通过的可控 provider Electron E2E 不代表外部真实模型或 Windows 安装包验收。真实模型的旧失败尚未复验，安装包测试本轮未运行。
3. 当前工作树原有大量未提交改动，本轮不创建提交或向远端写入；CDP 驱动等新文件仍需在后续提交时一同纳入。
