# P0 开发任务拆分（P0-a / P0-b）

> 依据：`基础开发规范设计稿-v0.1.md`（已通过三轮评审）与 `docs/requirements/README.md`。
>
> 执行规则：**每个阶段结束即停止，交 WorkBuddy 审核代码；审核通过后再进入下一阶段。**
>
> 范围：只拆规范 P0，不包含 v0.7 的 M0 十项、M0-A/B/C 与 S0 契约。

## 阶段门禁

| 阶段 | 范围 | 工期 | 退出条件 |
|---|---|---|---|
| **P0-a 工具链与最小骨架** | A1–A6 + lint / typecheck / test / build / boundaries | 约 2 个工程日 | 全部命令绿；负向证据入 `docs/testing.md`；提交后停止，等 WorkBuddy 审核 |
| **P0-b 规范与协作层** | B1–B8 + vendor / agent-notes / docs / secrets | 约 2–3 个工程日 | 全部 9 条 gate 绿；负向证据归档；提交后停止，等 WorkBuddy 审核 |

## P0-a 任务

### A1 开源审计 + 公开镜像 + 本地 git

- **输入**：D11、`docs/requirements/archive/` 原稿、`深入Agent/` 文件清单、`.workbuddy/`、`.idea/`。
- **产出**：`docs/requirements/public-manifest.json`、`docs/requirements/public/current-baseline.md`、`docs/requirements/README.md`、`.gitignore`、`git init` + 初始提交。
- **步骤**：逐文件分类 → 生成公开镜像与白名单 → 更新 `.gitignore` → `git init -b main` → 初始提交。
- **验收命令**：`git status --short` 干净；`public-manifest.json` 列出的文件全部存在；公开镜像与 v0.7 原稿除 private 引用与本地路径替换外内容一致；镜像中不再出现 `D:\WorkSpace` 或 `深入Agent/` 路径。
- **负向证据**：将 `深入Agent/*.pdf` 或 `docs/requirements/archive/` 原稿加入白名单 → `verify:docs`（B6）必须红；A1 本地审计记录必须标 private。
- **依赖**：无。
- **状态**：已完成（初始 commit `198a0c4`；公开镜像已脱敏 private 路径与精读笔记引用）。

### A2 根工具链 + 两个占位包

- **输入**：Node 24、pnpm 11、`@agent-desktop/*` 占位 scope。
- **产出**：`package.json`、`pnpm-workspace.yaml`、`tsconfig.base.json`、`tsconfig.json`、`.oxlintrc.json`、`vitest.config.ts`、`.editorconfig`、`.gitattributes`、`.nvmrc`、`lefthook.yml`、`scripts/install-lefthook.mjs`、`packages/domain`、`packages/runtime-pi`、`tests/smoke.test.ts`。
- **步骤**：写工具链骨架 → 建两个最小包 → `pnpm install` → 修到 lint/typecheck/test/build 全绿。
- **验收命令**：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`。
- **负向证据**：语法错误 → lint 红；`const notAString: string = 1` → typecheck/build 红；`expect(1).toBe(2)` → test 红。
- **依赖**：A1。
- **状态**：已完成。

### A3 根 `AGENTS.md` + `CLAUDE.md` + docs 索引

- **输入**：设计稿附录 A、v0.7、`docs/AGENTS.md`。
- **产出**：根 `AGENTS.md`（≤150 行）、`CLAUDE.md`、`docs/AGENTS.md`、`docs/README.md`。
- **步骤**：写常驻规则索引 → 写文档标准 → 写文档索引 → 核对链接与行数。
- **验收命令**：`(Get-Content AGENTS.md).Count` ≤150；`docs/README.md` 链接可解析。
- **负向证据**：`AGENTS.md` 超 150 行时 `verify:docs`（B6）必须红。
- **依赖**：A2。
- **状态**：已完成。

### A4 核心 docs

- **输入**：v0.7 §4、设计稿 §6.2。
- **产出**：`docs/architecture.md`、`docs/development.md`、`docs/testing.md`、`docs/security.md`、`docs/glossary.md`。
- **步骤**：按设计稿 §6.2 的问题清单逐份写；不写空章节；链接到 `docs/requirements/README.md`。
- **验收命令**：`pnpm verify:docs`（B6 后）；A4 阶段用人工逐节核对 + 相对链接检查。
- **负向证据**：公开文件写断链 → `verify:docs` 红。
- **依赖**：A3。
- **状态**：已完成。

### A5 `verify:boundaries` + dependency-cruiser

- **输入**：`packages/domain` / `packages/runtime-pi` 占位包、依赖边界规则。
- **产出**：`.dependency-cruiser.cjs`、`scripts/verify-boundaries.ts`、`package.json` 命令。
- **步骤**：写 forbidden 规则 → 写 CLI wrapper → 负向 fixture 验证 → clean run。
- **验收命令**：`pnpm verify:boundaries` → 0 violations。
- **负向证据**：`packages/domain/src/__boundary_fixture__.ts` 写 `import '@earendil-works/pi-coding-agent'` → exit 2；删除后 exit 0（已记录 `docs/testing.md`）。
- **依赖**：A2。
- **状态**：已完成。

### A6 P0-a 收口

- **输入**：A1–A5。
- **产出**：全量命令结果、`docs/testing.md` 的「P0 门禁证据」小节、P0-a 提交。
- **步骤**：跑全量命令 → 记录证据 → `git diff --cached --check` → 提交 → 停止。
- **验收命令**：`pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm build`、`pnpm verify:boundaries` 全部 exit 0。
- **负向证据**：见 `docs/testing.md` 表格；每个 gate 均有失败记录。
- **依赖**：A1–A5。
- **状态**：已完成（P0-a 提交见 `git log`）。

## P0-b 任务

| # | 任务 | 产出 | 验收命令 | 负向证据 | 依赖 |
|---|---|---|---|---|---|
| B1 | 5 个 skills | `.agents/skills/*/SKILL.md` | 结构与 frontmatter 检查；评审演练 | 缺 `description` / 错误触发条件 → review 拒绝 | A3 |
| B2 | Agent Notes + gate | `.agents/notes/README.md`、4 篇种子 note、`scripts/verify-agent-notes.ts` | `pnpm verify:agent-notes` | implemented 放进 proposed → 红 | A3 |
| B3 | vendor JSON 台账 | `vendor-provenance.json`、固定模板 MD、`render-vendor-provenance.ts`、`verify-vendor-provenance.ts` | `pnpm verify:vendor`、`render --check` | 缺 `sourceCommit` → 红 | A2 |
| B4 | GitHub 模板 + CI | `.github/*`、`ci.yml` | YAML 校验；本地等价命令 | 删除 required job → review 拒绝 | A5、B2、B3 |
| B5 | 开源门面 | README / LICENSE / CONTRIBUTING / COC / SECURITY / SUPPORT / GOVERNANCE / CHANGELOG | `verify:docs`（B6） | 断链 / 缺 DCO → 红或 review 拒绝 | A1、A4 |
| B6 | `verify:docs` | `scripts/verify-docs.ts` | `pnpm verify:docs` | 公开文件断链 → 红；private 文件不扫描 | A4、B5 |
| B7 | `verify:secrets` | `scripts/verify-secrets.ts`、lefthook/CI 接入 | `pnpm verify:secrets` | 假 key → 红 | A2 |
| B8 | P0-b 收口 | 9 条 gate 全量证据、5 分钟 Agent 演练 | 全部 P0 命令 | 证据缺失 → 不通过 | A6、B1–B7 |

**P0-b 状态**：B1–B8 已完成（提交见 `git log`）；等待 WorkBuddy 审核，审核通过后才进入下一阶段。

## 阶段结束动作

- P0-a：提交 `feat: complete P0-a toolchain and documentation skeleton`，输出改动文件、命令结果、负向证据，停止等 WorkBuddy 代码审核。
- P0-b：提交 `feat: complete P0-b standards and collaboration layer`，输出同样的评审包，停止等 WorkBuddy 代码审核。
- 未获审核通过不得进入下一阶段，不得合并 `main`。
