# 移植来源台账（vendor-provenance.md）

> 建立原因：v0.5 评审指出「只记录 DSH Git Commit 不足以复现实际参考版本」。本台账从第一版移植开始记录，作为 §4.14 / §4.15 的可追溯依据。
> 状态：**已建立，条目为计划态**（尚未执行任何移植）。任何移植代码合入前必须先在本文件登记。
> **v0.7 事实更正（2026-11-10）**：此前「DSH 工作区有未提交修改」的表述**不成立于主工作区**。复核结果见 §1；**移植基线仅取 `D:\WorkSpace\deepseek-harness`**。历史版本稿（v0.5 / v0.6）与旧评审稿保留原文、不原地改写，其过期表述以本文件与 v0.7 §4.14 为准。

---

## 1. 基线与适用范围

| 项 | 值 |
|---|---|
| Pi 官方仓库 | `D:\WorkSpace\pi`，remote `https://github.com/earendil-works/pi.git` |
| Pi 基线 | commit `2a32a605a9f18a5f0191f65358a2e764b2f69fc7`（2026-11-05），`git status` 干净 |
| DSH 仓库（**唯一移植基线**） | `D:\WorkSpace\deepseek-harness`，remote `https://github.com/deepseek-ai/deepseek-harness.git` |
| DSH 基线 | commit `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（0.2.2-rc.1，2026-11-04） |
| **DSH 主工作区状态** | **干净**（2026-11-10 复核：`git status --porcelain` = 0 条；HEAD `fcc0ad462` 未变；`git reflog` 仅 1 条 2026-11-06 clone 记录；无 stash、无 diff）→ 各条目默认 `worktreeDiff = none` |
| **其他本地工作区（不作为来源）** | 另有独立 worktree `D:\WorkSpace\deepseek-harness-brand`（分支 `mcustudio-brand-pack`，含 1 个未提交的 `productName` 覆盖）。**不纳入移植基线、不作为任何条目的来源**；`productName` 薄入口由本项目基于上游 `createElectronBuilderConfig()` 在 M0-A1 自行实现（v0.7 §9.1 / R21） |
| 适用 | 从 DSH / Pi 借鉴或移植的**代码、样式资产、构建脚本、设计**；纯"读文档学思路"不在此列，但需在架构稿标注依据 |
| 不适用 | 作为 npm 依赖引入的官方包（如 `@earendil-works/pi-coding-agent`），其版本由 `package.json` pin 管理 |

**基线的可复现规则**：
- 每次移植前重新执行 `git -C D:\WorkSpace\deepseek-harness status --porcelain` 并记录时间戳；
- 结果为空 → 填 `baselineCommit` + `sourcePath@commit`，`worktreeDiff = none`；
- 结果非空 → 除填 commit 外，把相关差异快照保存到 `vendor-snapshots/<date>-<name>.patch`（或把差异逐条写进"修改摘要"），并把该条改为 `worktreeDiff = included`、指向该快照；
- 任何条目都不允许只写 commit 而不说明工作区状态；**当前无 diff 可快照，`vendor-snapshots/` 目录无需建立**。

> **统计口径备注**：v0.6 的「370 个包引用 Cordis」作废。2026-11-10 实测 **383 / 410** 个 `package.json` 命中 `@deepseek-ai/cordis`（命令 `rg -l '@deepseek-ai/cordis' -g package.json | wc -l`；其他口径：依赖字段声明 381、任意 `cordis` 子串 390）。引用任何数字时须同时给出统计口径与日期。

---

## 2. 记录模板（每条移植必填）

| 字段 | 含义 |
|---|---|
| `id` | 唯一编号，如 `DSH-001` |
| `sourceCommit` | 源仓库 commit |
| `worktreeDiff` | `none` / `included（附快照路径）` |
| `sourcePath` | 源文件相对仓库根的路径 |
| `targetPath` | 落地到本项目的路径（或 `设计借鉴：无代码`） |
| `changeSummary` | 改了什么、为什么改（去 Cordis 依赖、改 Vue、去品牌等） |
| `license` | MIT / OFL / 自研；保留声明的位置 |
| `maintainer` | 后续维护责任人（**每条必须有**） |
| `verification` | 对应 M0 / S0 / S1 的验证项 |
| `date` / `status` | 日期；`planned` / `ported` / `verified` |

---

## 3. 首批条目（**全部为 planned，尚未移植**）

<!-- vendor-entries:start -->
| id | sourceRepo | sourceCommit | worktreeDiff | sourcePath | targetPath | kind | changeSummary | license | maintainer | verification | date | status |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| DSH-001 | DSH | fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159 | none | packages/client/ui-theme/src/styles/base.css<br>packages/client/ui-theme/src/styles/design-platform.css<br>packages/client/ui-theme/src/styles/focus.css<br>packages/client/ui-theme/src/styles/scrollbar.css<br>packages/client/ui-theme/src/styles/shiki.css<br>packages/client/ui-theme/src/styles/corner-shape.css<br>packages/client/ui-theme/src/styles/onboarding.css<br>packages/client/ui-theme/src/styles/brand-font.css<br>packages/client/ui-theme/src/styles/Montserrat-*.woff2<br>packages/client/ui-theme/src/styles/Montserrat-OFL.txt | apps/desktop/src/styles/vendor/ | style-asset | 直接复用 DSH 纯 CSS token、字体文件与 OFL 许可；组件层 Vue 自研。 | MIT + OFL | project-maintainer | M0-C | 2026-11-10 | planned |
| DSH-002 | DSH | fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159 | none | packages/client/ui-primitives/src/*.module.css | apps/desktop/src/styles/vendor/primitives/ | style-asset | 直接复用 DSH CSS Modules；需在 Vue 侧适配构建期哈希类名。 | MIT | project-maintainer | M0-C | 2026-11-10 | planned |
| DSH-003 | DSH | fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159 | none | apps/desktop/renderer/welcome.css<br>apps/desktop/renderer/mandatory-update.css<br>apps/desktop/renderer/update-dialog.css | apps/desktop/renderer/ | style-asset | 窗口框架、欢迎页与更新页样式参考。 | MIT | project-maintainer | M0-C | 2026-11-10 | planned |
| DSH-004 | DSH | fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159 | none | apps/desktop/electron-builder.config.mjs<br>apps/desktop/scripts/package-target.ts<br>apps/desktop/installer/*.nsh<br>apps/desktop/windows-signing/<br>apps/desktop/publishing/ | apps/desktop/build/ | build-script | 裁剪 DSH 打包/签名/更新链路；productName 薄入口由本项目实现。 | MIT | project-maintainer | M0-A1/M0-A2/M0-A3 | 2026-11-10 | planned |
| DSH-005 | DSH | fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159 | none | packages/sandbox/sandbox-windows-acl/src/acl-skill.ts<br>packages/sandbox/sandbox-windows-acl/src/acl.ts<br>packages/sandbox/sandbox-windows-acl/src/ffi.ts<br>packages/sandbox/sandbox-windows-acl/src/grant.ts<br>packages/sandbox/sandbox-windows-acl/src/index.ts<br>packages/sandbox/sandbox-windows-acl/src/path-boundary.ts<br>packages/sandbox/sandbox-windows-acl/src/runner.ts<br>packages/sandbox/sandbox-windows-acl/src/spawn.ts<br>packages/sandbox/sandbox-windows-acl/src/token.ts<br>packages/sandbox/sandbox-windows-acl/src/win32-abi.ts<br>packages/sandbox/sandbox-windows-acl/src/workspace-sid.ts | packages/sandbox/src/win32/ | port | 移植 Win32 受限令牌调用序列；ffi/win32-abi/path-boundary 为移植核心，acl-skill 是否移植需在 M0-B 裁定。 | MIT | project-maintainer | M0-B；8 类绕过测试至少 6 类有结果 | 2026-11-10 | planned |
| DSH-006 | DSH | fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159 | none | packages/session/session-persistence-jsonl/src/storage.ts<br>packages/session/session-persistence-jsonl/src/format.ts<br>packages/session/session-persistence-jsonl/src/generation.ts<br>packages/session/session-format-v*/ | packages/event-store/ | design-reference | 借鉴 JSONL 持久化、单写者锁、版本迁移链；不搬代码。 | MIT | project-maintainer | S1 | 2026-11-10 | planned |
| DSH-007 | DSH | fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159 | none | packages/core/tools/<br>packages/guard/timeout-policy/<br>packages/spill/ | packages/tool-registry/ | design-reference | 借鉴 AbortSignal、ABORTED_BEFORE_DISPATCH、SpillLocator 与 pre-execute 门禁契约。 | MIT | project-maintainer | S1 | 2026-11-10 | planned |
| DSH-008 | DSH | fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159 | none | packages/interaction/user-approval/<br>packages/interaction/permission-presets/ | packages/approval-service/ | design-reference | 借鉴审批 waterfall、双事件审计与 fail-closed；第一版只接一个审批服务。 | MIT | project-maintainer | S1 | 2026-11-10 | planned |
| DSH-009 | DSH | fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159 | none | apps/desktop/src/main.ts<br>apps/desktop/src/ipc.ts<br>apps/desktop/src/host-process.ts<br>apps/desktop/src/windows-layout.ts | apps/desktop/ | design-reference | 借鉴 Electron 生命周期、最小 preload、单实例锁、退出前任务查询。 | MIT | project-maintainer | M0-A | 2026-11-10 | planned |
| DSH-010 | DSH | fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159 | none | packages/bundle/<br>.agents/notes/implemented/architecture/2026-08-05-profile-plugin-bundles.zh.md | docs/architecture.md | design-reference | 借鉴 profile/bundle 有序 patch 层与 manifest 纯数据范式；不引入 Cordis。 | MIT | project-maintainer | S2a | 2026-11-10 | planned |
<!-- vendor-entries:end -->

> 每条 `planned → ported` 时补齐模板全部字段；`ported → verified` 需附对应验证项证据路径。

**DSH-005 清单说明（C3，2026-11-10 实测 `packages/sandbox/sandbox-windows-acl/src/` 共 11 个文件）**：
- **`ffi.ts`（koffi FFI 声明）、`win32-abi.ts`（Win32 ABI 结构 / 常量）** —— 移植核心，缺任一则受限令牌序列无法建立；
- **`path-boundary.ts`（路径边界判定）** —— 绕过面测试的依据（§4.10.4 / M0-B）；
- `acl-skill.ts` 为诊断 Skill，须在移植时明确「随策略层一起移植」或「明确排除」；
- 旧台账只列 `acl/token/grant/runner/spawn/workspace-sid.ts` 6 个文件，**只按旧清单搬，ACL PoC 必然跑不起来**；
- 该包 `tests/` 另有 17 个 spec 可作绕过测试参考，但第一版不搬测试框架。

---

## 4. 合规与维护规则

1. **许可**：DSH / Pi 均为 MIT。移植代码必须保留原 `LICENSE` 版权声明与 `THIRD_PARTY_NOTICES.md`（见架构稿 §9.1）；`Montserrat-*.woff2` 另受 **SIL OFL** 约束，须随附 `Montserrat-OFL.txt`。
2. **品牌**：`packages/client/ui-brand-official/` **禁止移植**（其 `README.md:44` 明确自有身份部署不组合该包）。品牌名、鲸鱼插画、官方 logo、安装器多语言文案、`protocols[0].name`、图标等必须替换为自有资源（§9.1）。**当前开发期暂用名为 `McuStudio Harness`（§7-2，最终名待定）；其中 "Harness" 与 DSH（DeepSeek Harness）无关联，不得暗示官方背书；正式发布前须完成商标检索与全量替换（R22）**。
3. **依赖红线**：移植后代码中**不得出现 `import ... from '@deepseek-ai/*'`**；`vendor/cordis` 第一版不引入（§4.14）。合入前跑一次依赖扫描。
4. **版本锁定**：`sourceCommit` 固定 `fcc0ad462`，不跟随上游自动升级；如需同步，单独评审、跑 S0 回归、并新增一条记录（不覆盖旧条目）。
5. **维护责任**：每个条目指定 `maintainer`；无人认领的条目不允许进入 `ported` 状态。
6. **与架构稿同步**：新增/变更条目后，同步更新架构稿 §4.14 / §4.15 的借鉴索引与 §8 风险台账。

---

## 5. 待办

- [ ] 首次移植前重跑 `git -C D:\WorkSpace\deepseek-harness status --porcelain` 并记录时间戳；**仅当非空时**才把 `git diff` 快照落到 `vendor-snapshots/`（当前为空，无需建立该目录）。
- [ ] DSH-005 移植前确认 `ffi.ts` / `win32-abi.ts` / `path-boundary.ts` 三件齐备，并裁定 `acl-skill.ts` 移植或排除；M0-B 按 §4.10.4 的 **8 类绕过测试至少 6 类有结果**验收。
- [ ] DSH-001/002 落地前做 **CSS 变量引用完整性扫描**（§4.15 / M0-C）：`base.css` 注释声明部分基础变量来自上游 deepsuite 主题，需确认所有 `var(--dsw-*)` 在本项目中有定义。
- [ ] 为 DSH-004 的 `:dir` / NSIS / EV 签名 + 差分更新分别建立验收记录（§5 M0-A1/A2/A3）；`productName` 覆盖由本项目自行实现，不引用其他工作区的未提交改动。
