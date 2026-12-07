# 第三方许可通知（Third-Party Notices）

本仓库的桌面渲染层包含从 DSH（`deepseek-harness`）移植的代码与样式资产，以及 Montserrat 字体。
适用的许可声明随桌面产物一并交付；组件提取文件保留 `sourceCommit` / `sourcePath` header，整套原版源码的来源由 manifest 逐文件登记；完整条目见 `vendor-provenance.json` 与 `vendor-provenance.md`。

## DSH（deepseek-harness）— MIT License

- 上游仓库：`https://github.com/deepseek-ai/deepseek-harness`
- 当前 DSH 源码基线：commit `9c2670d3bce5275e0d1610272958121af87787bb`（0.2.2-rc.5）；早期组件移植始于 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（0.2.2-rc.1）。
- 适用文件：`apps/desktop/renderer/src/components/approval/`、`apps/desktop/renderer/src/components/diff/`
  下带来源 header 的移植文件，`apps/desktop/renderer/src/styles/vendor/` 下 DSH-001 / DSH-002 登记的 CSS，以及
  `apps/desktop/src/preload-menu.ts`、`preload-windows.ts`、`windows-layout.ts` 的 Windows 标题栏适配（DSH-026）；
  `packages/runtime-pi/src/coding-resources.ts` 的上下文职责与时间刷新设计参考（DSH-027）。
- 官方品牌、账号、遥测及暂停能力按产品装配裁剪；版本与独立许可随对应工作区依赖锁定。
- **本地 DSH 源码预览**：`vendor/dsh-frontend/manifest.json` 记录源码和生成的浏览器契约。
  `vendor/dsh-frontend/source/` 保留上游 MIT 文本、第三方通知、Cordis 及其基础库许可、Montserrat OFL 与 FortuneSheet 许可。
  PDF.js 及其字库、解码器与表格依赖的完整许可文本由上游构建配置写入对应的延迟加载包；npm 依赖版本见 `pnpm-lock.yaml`。

```text
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Montserrat 字体 — SIL Open Font License 1.1

- 资产：`vendor/dsh-frontend/source/packages/client/ui-theme/src/styles/montserrat-*.woff2`；完整来源见该包 manifest。
- 完整许可文本：`apps/desktop/renderer/src/styles/vendor/Montserrat-OFL.txt`（随产物交付，不得单独移除）。

## 项目开发 Skills

下列 Skill 随源码保存在 `.agents/skills/`，各目录保留独立许可。

- Addy Osmani 的 `api-and-interface-design`、`ci-cd-and-automation`、`code-simplification`、`observability-and-instrumentation`、`performance-optimization`、`spec-driven-development` 使用 MIT。 [许可文本](.agents/skills/api-and-interface-design/LICENSE)
- `source-driven-development` 与 `accessibility-engineering` 按 Harness 的依赖验证和桌面验收流程改写，各目录保留 MIT 许可。 [版本取证上游](https://github.com/addyosmani/agent-skills/blob/57d90c8b288b6d87787e6451f24af6e095ef4488/skills/source-driven-development/SKILL.md) · [无障碍上游](https://github.com/addyosmani/agent-skills/blob/57d90c8b288b6d87787e6451f24af6e095ef4488/skills/accessibility-engineering/SKILL.md) · [许可文本](.agents/skills/source-driven-development/LICENSE)
- `mcu-code-review` 的可达性、回归归因和信任边界检查借鉴上游评审方法，`mcu-doc` 的示例复核借鉴上游文档审校流程。 [代码评审](https://github.com/addyosmani/agent-skills/blob/57d90c8b288b6d87787e6451f24af6e095ef4488/skills/code-review-and-quality/SKILL.md#review-process) · [安全审查](https://github.com/addyosmani/agent-skills/blob/57d90c8b288b6d87787e6451f24af6e095ef4488/skills/security-and-hardening/SKILL.md#process-threat-model-first) · [文档审校](https://github.com/addyosmani/agent-skills/blob/57d90c8b288b6d87787e6451f24af6e095ef4488/skills/documentation-and-adrs/SKILL.md#prose-review) · [许可文本](.agents/skills/source-driven-development/LICENSE)
- Matt Pocock 的 `codebase-design` 使用 MIT。 [许可文本](.agents/skills/codebase-design/LICENSE)
- Context Engineering Agent Skills Contributors 的 `evaluation` 使用 MIT。 [许可文本](.agents/skills/evaluation/LICENSE)
- Trail of Bits 的 `property-based-testing` 使用 CC BY-SA 4.0。本地将 `effort` 移入 `metadata`。 [来源与署名](.agents/skills/property-based-testing/NOTICE) · [许可文本](.agents/skills/property-based-testing/LICENSE)
- Vercel Engineering 的 `vercel-react-best-practices` 使用 MIT。本地调整了相对链接与示例资源路径。 [来源与许可文本](.agents/skills/vercel-react-best-practices/LICENSE)
- Anthropic 的 `frontend-design` 使用 Apache-2.0。 [来源](https://github.com/anthropics/skills/tree/main/skills/frontend-design) · [许可文本](.agents/skills/frontend-design/LICENSE.txt)
- Next Level Builder 的 `ui-ux-pro-max` 使用 MIT。 [来源](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) · [安装与移除记录](.agents/skills/ui-ux-pro-max/NOTICE.txt) · [许可文本](.agents/skills/ui-ux-pro-max/LICENSE)

## npm 运行时依赖

- `7z-wasm` 提供 7-Zip 的 WebAssembly 解码器。`License.txt` 和 `unRarLicense.txt` 随依赖进入安装包。源码和构建脚本见 [7z-wasm](https://github.com/use-strict/7z-wasm)。

`react`、`react-dom`、`diff`、`clsx` 等生产依赖的许可文本由各自 npm 包内的 LICENSE 文件提供；
打包时由 electron-builder 随 `node_modules` 一并收集，不在此重复。

## ThinkRail（JetBrains/thinkrail）— Apache License 2.0（设计参考）

- 上游仓库：`https://github.com/JetBrains/thinkrail`
- 参考基线：commit `883affb98416fddd2d8c4f7f18fba92cc435cb4b`
- 用途：仅作**设计参考**——借其提供方设置的契约命名（`ProviderStatus` / `ProviderStatusReport` / `CustomEndpoint`）与状态合并、端点探测的算法思路（`THINKRAIL-001`）、Pi 队列镜像与编辑/删除/插话算法（`THINKRAIL-002`），设置信息架构与交互模式（模型可见性、输入框大小、终端、MCP 服务器，`THINKRAIL-003`），Prompt 模板管理（全局/项目作用域与编辑器，`THINKRAIL-004`），模型上下文窗口覆盖（`THINKRAIL-005`），系统通知（轮次/审批状态观察、前台抑制与原生通知入口，`THINKRAIL-006`），以及子智能体 delegation 核心与角色分层的接口和边界（`THINKRAIL-008`）；McuStudio 内部以 Pi 原生 `ModelRuntime`（`auth.json` / `models.json`）、`packages/mcp-client`、Pi prompt templates、DSH 前端与 Electron 原生 API 重新实现，**不引入 `@thinkrail/*` 运行时依赖**，也不复制其源码。
- 完整许可文本：`https://www.apache.org/licenses/LICENSE-2.0`（Apache-2.0 允许商业使用、修改与再分发，须保留版权与许可声明并标注修改）。
- 技能目录及兼容目录加载参考 `packages/server/src/agent/skillCatalog.ts`、`skillSources.ts`（THINKRAIL-007）；通过 Pi 扩展点独立适配，不复制源码或引入 ThinkRail 运行时。

## embeddedskills — MIT License

- 上游脚本及 MIT 许可随 `apps/agent-host/resources/embeddedskills` 交付。同目录包含本地补充的 Skill 和脚本。 [能力索引](apps/agent-host/resources/embeddedskills/MCU-STUDIO.md)

- 来源：[Workflow Skill](https://github.com/zhinkgit/embeddedskills/blob/5d61e96268f10249b3dc1513aa253df86c8ef263/workflow/SKILL.md)、[Keil Skill](https://github.com/zhinkgit/embeddedskills/blob/5d61e96268f10249b3dc1513aa253df86c8ef263/keil/SKILL.md)、[GCC Skill](https://github.com/zhinkgit/embeddedskills/blob/5d61e96268f10249b3dc1513aa253df86c8ef263/gcc/SKILL.md) 与 [Keil 日志解析](https://github.com/zhinkgit/embeddedskills/blob/5d61e96268f10249b3dc1513aa253df86c8ef263/keil/scripts/keil_build.py)。
- 移植工程发现与构建规划流程、Keil Target 和 CMake Preset 的选择及诊断说明，接入 `workflow` 的会话构建指引。将 `parse_log()` 的 UV4 错误数、警告数和 Flash/RAM 统计移植到操作 Host 的流式日志摘要。 [上游编译器参考](https://github.com/zhinkgit/embeddedskills/blob/5d61e96268f10249b3dc1513aa253df86c8ef263/keil/references/compiler-notes.md) · [来源台账](vendor-provenance.md)

```text
MIT License

Copyright (c) 2026 luhao200

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

1. The above copyright notice and this permission notice shall be included in
   all copies or substantial portions of the Software.

2. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
   SOFTWARE.
```
