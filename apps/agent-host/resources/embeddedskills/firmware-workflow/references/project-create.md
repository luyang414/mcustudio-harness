# 会话内新建工程

用户明确要求创建 MCU 工程、当前工作区是空目录时使用 `mcu_project`。已有工程按其入口继续修改或构建。工作区非空时提示打开空目录。

1. 调用 `mcu_project(action=resolve)`，带上用户给出的完整 `part` 或在「工程模板」页选定的 `templateId`。`needs_input` 时用 `ask_user` 从返回候选中补齐料号或版本。`package_missing` 表示当前模板和已安装包都无法建该料号的工程，可到「知识库」查找有旧版生成器的包，或使用用户明确指定的原厂例程。使用例程时复制至空目录后核对料号、SDK 和构建入口。
2. `ready` 后若回执有 `vendorSkill`，用 `read_skill(name=vendorSkill)` 读取。`plan` 传入 `part`、回执的 `templateId` 或旧包 `pin` 中的 `skillId`、`version`、`contentFingerprint`，以及已知的 `library`、`toolchain`、`projectName`。只补问缺失的必要字段。厂商模板需要用户明确提供对应版本的本地 SDK 绝对路径 `sdkRoot`。旧包可用随包 SDK，缺少独立 SDK 的用户也可以主动选择已安装且经审阅的旧生成器。有 `guide` 和 `pin` 时可用 `read_skill(name=pin.skillId, path=guide)` 读系列指引。
3. 预览成功后在会话说明目录、料号与封装、库、SDK、工具链、文件数和告警。用回执中的 `planHash` 调用 `mcu_project` 的 `create`，交由 Host 显示执行确认。拒绝、取消后结束创建。预览过期时重新预览并说明变化。
4. 根据回执说明工程目录、`mcustudio.json` 和静态检查。厂商模板路径生成工程配置后即可开发，学习资料与硬件视图可按需在工程页绑定知识包。旧包路径把选定版本写入工程锁，下轮对话按工程锁加载。`created_with_error` 或 `verify_failed` 时，报告已写入的范围和失败原因，避免对非空目录重复创建。
5. 只建工程时交付骨架。用户同时要求实现功能时，读取生成的源码、工程文件和实际选用的 SDK。使用随包 SDK 时，下一轮可用已绑定知识包提供的来源读取工具。按需补代码、SDK 依赖及构建引用，再按[会话构建](session-build.md)编译并核对产物。仅在用户请求上板时进入[设备执行与结果交接](execute.md)。
