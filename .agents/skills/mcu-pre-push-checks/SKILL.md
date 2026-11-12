---
name: mcu-pre-push-checks
description: Use before committing, pushing, opening a PR, or claiming checks pass in mcustudio-harness.
---

# Checks before completion

1. 读取 `git status --short --branch` 与改动，保护既有未提交工作。
2. 按[检查矩阵](../../../docs/engineering.md#测试与检查)选择覆盖改动面的最小检查；包结构需构建，DSH 入口需源码构建和桌面冒烟，门禁需负向控制。
3. 每条命令读取退出码与关键输出。失败先修复；已通过且未受后续变更影响的检查不重复。
4. 检查 `git diff --check`，不提交密钥、私有归档、依赖或构建产物。
5. 输出实际命令与结果；需要长期维护的负向验证方法写入工程手册，不再新建阶段证据台账。
