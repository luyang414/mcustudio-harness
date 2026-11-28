# 子系统

本目录按变更面维护各子系统的接口、状态机、限额和失败语义；跨子系统关系见[总架构](../architecture.md#架构)。页面按“修改某项行为时需要一起理解什么”拆分，不按 package 数量平均分配；没有独立读者或独立变更面的内容留在总架构、安全或开发页。

| 页面 | 负责 |
|---|---|
| [desktop-shell.md](desktop-shell.md) | Electron main、preload、Host 生命周期、工作区注册与切换、用户终端 |
| [desktop-renderer.md](desktop-renderer.md) | DSH renderer 适配、消息与轨迹投影、会话元数据、统计显示 |
| [desktop-protocol.md](desktop-protocol.md) | Coding RPC、查询、历史与工具结果分页、快照和 journal |
| [agent-presets.md](agent-presets.md) | 会话级 Agent 预设、组合边界、选择锁定和失败语义 |
| [coding-tools.md](coding-tools.md) | 文件、搜索、读取和命令工具的契约、预算与边界 |
| [runtime-pi.md](runtime-pi.md) | Pi 适配、语义事件、资源加载、技能目录与压缩边界 |
| [knowledge-assets.md](knowledge-assets.md) | 受管知识资产的预检、暂存、原子发布、可见索引、固定引用与受管原件读取 |
| [knowledge-session.md](knowledge-session.md) | 知识工具受控启用、工程绑定、上下文生命周期、历史重放与知识 Skill 接线 |
| [knowledge-packaging.md](knowledge-packaging.md) | 知识运行时随包布局、固定版本与清单、运行环境指纹、打包核验 |
