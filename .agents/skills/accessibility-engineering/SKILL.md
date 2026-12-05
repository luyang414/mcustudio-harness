---
name: accessibility-engineering
description: "Use when auditing an existing desktop control or flow for accessibility or investigating missing labels, broken keyboard navigation, lost focus, screen-reader announcements, zoom, or contrast. 适用于已有桌面界面的无障碍审计与缺陷复核。"
license: MIT
---

# 桌面无障碍审计

1. **圈定实际入口和状态。** 从用户操作找到当前桌面入口、实际渲染组件及共享控件。记录要核对的打开、等待、报错、取消或关闭等状态。新控件的设计参考 [frontend-design](../frontend-design/SKILL.md) 和 [ui-ux-pro-max](../ui-ux-pro-max/SKILL.md)。
2. **检查语义和交互。** 优先审源码、已有组件测试和现有验收证据。确认名称、角色、状态、表单标签和错误关联。按下表选与目标相关的检查。

| 检查面 | 要观察的行为 |
| --- | --- |
| 键盘与焦点 | Tab 和 Shift+Tab 顺序符合操作顺序，焦点始终可见，按控件语义用 Enter、Space 或方向键操作。模态框打开时焦点进入预期控件，打开期间 Tab 与 Shift+Tab 在框内循环，关闭时返回合理位置。Escape 沿用当前取消语义。以键盘走完或退出流程。 |
| 屏幕阅读器 | 核对名称、角色和状态的播报，表单错误能定位到对应字段，异步状态在需要时播报。记录实际 Electron 环境及辅助技术，例如 Windows NVDA。 |
| 视觉 | 检查对比度、200% 缩放、高对比度模式和适用的减少动态效果。操作结果和错误状态有独立于颜色的提示。准则依据见 [WCAG 2.2](https://www.w3.org/TR/WCAG22/)。 |

3. **保留证据边界。** 可用且在本次范围内的自动化扫描用于发现候选问题。按[桌面测试规则](../../../AGENTS.md#路径与检查)决定是否运行真实窗口。分别记录源码、组件测试、真实键盘和屏幕阅读器的证据，未操作的项目标为待验证。合规判断限定到已覆盖的界面状态与准则。
4. **交付可复现的发现。** 写清入口、状态、操作序列、预期与实际、用户影响、证据和适用准则。修复时优先复用现有原生语义控件或共享组件，按原操作序列复核，并保留适用的回归断言。

示例：审计会话内审批弹窗时，分别检查键盘能否选择预期操作、Escape 是否走取消路径，以及关闭后焦点是否恢复。通过 JSX 确认可访问名称后，将实际播报和焦点移动按各自的证据报告。

[上游来源与许可](../../../THIRD_PARTY_NOTICES.md#项目开发-skills)
