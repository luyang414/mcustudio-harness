# 一手界面 UI 规范

本页定义 `apps/desktop/renderer/src` 下一手页面与浮层的视觉与组件规范。DSH 外壳自带界面（对话、输入框、侧栏、设置、模型、终端、轨迹）不在此列，只作为令牌来源。目标是所有一手界面只用令牌、只用语义色、排版成档、复用共享原语。

## 适用范围与边界

适用：右侧「项目」的工程与硬件页、知识库、新建工程与安装弹窗、代码审查页、账号页、会话内证据、注入式浮层（完整内容 reader、权限提示）。

不适用：DSH 外壳自带页面。

旧版备用渲染器（`App.tsx`、`components/coding`、`components/approval`、`components/dialog`、`components/diff`、`styles/app.css`）只作为 `--compat-desktop`、e2e 与 smoke 的兼容渲染器，由 `vite` 以 `renderer/src/main.tsx` 为入口打包进 `renderer-dist` 并随包发布。DSH 外壳不从这里导入任何界面，不在此新增界面；退役该渲染器需同时调整 vite 入口、打包清单与 compat e2e，不按普通 UI 改动处理。

应用包禁止 `import '@deepseek-ai/*'` 运行时依赖。一手页面通过本地原语层与令牌实现，不直接引用 DSH React 组件。

## 令牌

颜色取自 DSH 主题别名，深色由 `body[data-ds-dark-theme]` 提供同名令牌；映射集中在 [mcu-theme.css](../../apps/desktop/renderer/src/styles/mcu-theme.css)。一手样式不得新增色值；需要 fallback 时其值必须等于对应令牌。

| 语义 | 令牌 | 取值来源 |
|---|---|---|
| 主文字 | `--mcu-ink` | `--dsw-alias-label-primary` |
| 次级文字 | `--mcu-ink-secondary` | `--dsw-alias-label-secondary` |
| 面板底色 | `--mcu-surface` | `--dsw-alias-bg-layer-1` |
| 浅底 | `--mcu-surface-subtle` | `--dsw-alias-markdown-code-block` |
| 选中底 | `--mcu-surface-selected` | `--dsw-alias-markdown-tag` |
| 悬停底 | `--mcu-surface-hover` | `--dsw-alias-interactive-bg-hover` |
| 发丝线 / 更浅线 | `--mcu-line` / `--mcu-line-subtle` | `--dsw-alias-border-l2` / `--l1` |
| 强调（仅当前项） | `--mcu-accent` | `--dsw-alias-link` |
| 已核对 | `--mcu-success` | `--dsw-alias-state-success-primary` |
| 需注意 | `--mcu-warning` | `--dsw-alias-state-warn-primary` |
| 错误 | `--mcu-error` | `--dsw-alias-state-error-primary` |
| 等宽数据 | `--mcu-mono` | `--ds-font-family-code` |

字号只有五档：`--mcu-font-caption` 12 / `--mcu-font-secondary` 13 / `--mcu-font-body` 14（跟随内容字号轴）/ `--mcu-font-large` 22 / `--mcu-font-display` 24。行高对应 `--mcu-leading-caption` 18 / `--mcu-leading-body` 22 / `--mcu-leading-title` 30。

字重只有 `--mcu-weight-medium` 500 与 `--mcu-weight-semibold` 600，不使用 700。

圆角只用 `--mcu-radius-xs` 4 / `--mcu-radius-sm` 8 / `--mcu-radius-md` 12 / `--mcu-radius-pill` 999，不写字面圆角。

间距只用 `--mcu-space-1` 4 / `-2` 8 / `-3` 12 / `-4` 16 / `-5` 24 / `-6` 32。控件高度用 `--mcu-control-sm` 24 / `--mcu-control` 28 / `--mcu-control-lg` 32。

## 颜色

颜色只承担状态：强调色只表示当前选中或当前项，绿色只表示已核对，橙色只表示需注意，红色只表示错误，其余一律用主/次文字与发丝线。引脚类型等分类靠文字标签和边框区分，不靠填充色。深色主题不写分支。

## 排版

字号只取上述五档，辅助细节最小 `--mcu-font-caption` 12，引脚脚号等最小可读字号同样为 12。料号、脚号、频率、寄存器值等数据使用 `--mcu-mono` 并开启 `font-variant-numeric: tabular-nums`。中文标签不使用 `text-transform: uppercase` 与 `letter-spacing`。

## 结构

结构用发丝线分节，不用同构白卡堆叠；同类区域保持同一圆角与间距档。加载、错误、空数据、知识包不可用四类状态页使用同一版式，并在文案下给出下一步动作。

## 组件

一手页面必须使用 [原语层](../../apps/desktop/renderer/src/ui/index.ts)，不手写裸 `<button>`、`<input>`、`<select>`，不各自实现页签、徽标、字段与弹窗样式：

- `Button`：`default` / `primary` / `ghost` / `danger` × `sm` / `md`。
- `IconButton`：图标按钮，`aria-label` 必填。
- `Badge`：`neutral` / `success` / `warning` / `danger` / `info`。
- `TabBar`：`role="tablist"`，发丝下划线选中态。
- `Field` / `TextInput` / `TextArea` / `Select`：标签、提示与错误一体。
- `StatusPage`：加载 / 错误 / 空 / 不可用四态，带主动作与次动作。
- `EmptyState`：空态，基于 `StatusPage`。
- `Disclosure`：`details/summary` 折叠。

新增原语只在 `ui/` 增补，页面不得复制或改写原语样式。

## 无障碍

焦点用 `focus-visible` 可见；图标按钮有可访问名称；选中与展开通过 `aria-selected` / `aria-expanded` 暴露；错误提示用 `role="alert"`；状态不只用颜色区分；尊重 `prefers-reduced-motion`，关闭非必要过渡。

## 验收

- 一手样式不含新增硬编码色值，fallback 值等于令牌。
- 字号、字重、圆角、间距全部来自档位。
- 页面无裸控件、无内联 `style`；状态页四态齐备。
- 浅色与深色主题下文本对比度与分隔线均满足可读要求。

## 目录

令牌表在 [mcu-theme.css](../../apps/desktop/renderer/src/styles/mcu-theme.css)，原语在 [ui/index.ts](../../apps/desktop/renderer/src/ui/index.ts)。
