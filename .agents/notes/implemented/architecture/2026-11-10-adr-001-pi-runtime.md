# Agent Note: ADR-001 Pi runtime

Status: implemented

## Problem

产品从垂直 MCU 工具转为通用 Agent 桌面平台，需要决定宿主运行时与桌面壳的路线，同时保留沙箱、打包、会话恢复等工业能力。

## Decision

采用 Pi SDK 和独立 Host；`packages/runtime-pi` 是唯一允许依赖 Pi SDK 的包，`packages/domain` 不依赖 Pi。桌面复用范围按[桌面对齐修订](../../../../docs/requirements/public/desktop-alignment.md)：裁剪移植 Electron / React 源码，不引入 DSH 运行时。

## Alternatives considered

- **DSH 做宿主**：现成桌面壳和插件市场，但绑定 Cordis 与上游开发者预览，无法满足完全自有 UI/品牌边界。
- **只复用 CSS、Vue 自研**：保持现有样式但需要重做组件、交互和测试，无法利用 DSH 已成熟的桌面代码。
- **自研 Agent Loop**：可控但重复造轮子，长期维护成本高。
- **DeepAgents**：Python 生态与 Electron/TS 桌面端不匹配。

## Consequences

- 获得完全自有的 UI/UX 与领域能力定义方式；承担独立 Node 运行时、打包签名与调度成本。
- 回退条件与代价记录在 v0.7 §0；不得静默切换。
