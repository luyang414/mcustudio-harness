# 会话内新建工程

用户明确要求创建 MCU 工程、当前工作区是空目录时使用 `mcu_project`。已有工程按其入口继续修改或构建。工作区非空时提示打开空目录。

1. 调用 `mcu_project(action=resolve)`，带上用户给出的完整 `part`、已安装的 `templateId`，以及知识包 `skillId`/`version`/`contentFingerprint`（如果已选）。`needs_input` 时用 `ask_user` 从返回候选补齐料号、模板或知识包。`sdk_missing` 或 `package_missing` 表示没有已安装知识包提供模板要求的 SDK，可到「知识库」安装对应版本；不要要求用户另给本地 SDK 路径。
2. `ready` 后用 `read_skill(name=vendorSkill)` 读取模板自带的建工程 Skill。`plan` 传 `part`、回执的 `templateId`、知识包 `skillId`/`version`/`contentFingerprint`、`library`、`toolchain` 和 `projectName`；只补问缺失的必要字段。SDK 根目录和版本来自所选知识包的包内 SDK，不再传 `sdkRoot`，也不使用模板目录外的 SDK。
3. 预览成功后在会话说明目录、料号与封装、库、SDK、工具链、文件数和告警。用回执中的 `planHash` 调用 `mcu_project` 的 `create`，交由 Host 显示执行确认。拒绝、取消后结束创建。预览过期时重新预览并说明变化。
4. 根据回执说明工程目录、`mcustudio.json` 和静态检查。成功回执会同时记录模板版本和知识包版本；下一轮按工程锁加载知识包。`created_with_error` 或 `verify_failed` 时，报告已写入的范围和失败原因，避免对非空目录重复创建。
5. 只建工程时交付骨架。用户同时要求实现功能时，读取生成的源码、工程文件和实际选用的包内 SDK。按需补代码、SDK 依赖及构建引用，再按[会话构建](session-build.md)编译并核对产物。仅在用户请求上板时进入[设备执行与结果交接](execute.md)。
