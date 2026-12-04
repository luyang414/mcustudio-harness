# 桌面壳与生命周期

本页定义 Electron main、preload、Host 生命周期和工作区注册/切换的契约；安全总则见[安全](../security.md#安全)。

## 进程与协议

Electron 开启 `contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，禁止任意导航和新窗口。preload 只公开固定动作。main 和 Host 校验帧 schema、长度、枚举、实例、工作区、会话和轮次；旧动作、越界输入和迟到响应拒绝。目录切换只接受系统选框待采用结果或已登记工作区 ID；活动执行、未知执行及迟到选框拒绝。

## Host 与工作区

Host 握手超时或取消会请求终止进程，迟到的 ready 不重新连接。退出与应用数据维护等待原 Host 和候选 Host 的实际退出事件，超时会中止操作。执行过停机的导入或重置在流程结束后进入待重启状态，应用仍可正常退出。最近工作区最多保留 50 项，淘汰时保留初始工作区、当前活动项和本次选择项。

DSH 的休眠工程窗口在工作区操作期间获得焦点时，Main 保留最近一次恢复请求。锁释放后，窗口仍存活且保持焦点才尝试恢复，并重新核对当前 Host 能否安全释放。

工作区注册表按绝对路径生成稳定 ID，兼容读取旧路径数组，并将显示标题持久化到用户级 `workspaces.json`；重命名只改变标题。删除仅移除工作区登记（当前活动工作区也允许），目录和会话日志保留，其会话继续显示在“未分组”并可直接打开；已删除根以 `detached` 记录持久化，重新选择同一目录时恢复为工作区。Electron main 在执行时重校验登记 ID、未分组根与活动工作区。

工作区切换先等待候选 Host 握手成功，再释放原 Host、提交活动根目录与视图；替换期间屏蔽旧 Host 通知，启动失败保留原工作区。重启 Host 与工作区切换共用同一忙锁：重启重建客户端以应用新的 Pi 配置目录，等待期间拒绝切换，写回前核对当前 Host 与工作区；重启被拒绝时设置页显示原因，不显示“正在重启”。动作响应携带主进程已确认的 Host 视图版本，前端等订阅达到该版本后才返回；不要求无状态变化的动作递增版本。会话切换清理发送去重状态。审批回复成功后才消费界面事件，提交期间拒绝重复回复；桥超时会取消底层待确认请求并清理监听器，过期批准不产生执行票据。模型重配在关闭、启动或轮次尚未收尾时拒绝。

Main 为已登记根分配 `<home>/workspaces/<workspaceId>/` 作为 Host 的状态根，Pi 会话日志持久化在该根下。旧工程内 `.mcu-desktop` 保留原位，应用使用新的状态根读写。Host 使用工作区内的 Pi 会话 ID，DSH 界面以工作区 ID 与 Pi 会话 ID 共同区分消息、标题和草稿。

Main 按窗口登记的工程投递活动 Host 视图。切换到已有窗口的工程时，两个窗口保留各自的工程归属，目标窗口接管活动视图，发起窗口恢复原会话选择。切回未连接 Host 的工程窗口时，在当前工程没有待处理操作的条件下恢复该窗口上次活动的会话。

Main 优先使用未归档的 `MCU_SESSION_ID` 启动 Host。指定 ID 缺少索引行时，Host 有日志则从 Pi 恢复摘要与已保存的预设，无日志则准备空白会话。没有显式目标时，Main 按状态根 `config/sessions.json` 的 `updatedAt` 优先选择最近的未归档非空会话。DSH 新建可通过 `createSession(reuseInitial)` 领取一次启动空白。

Renderer 从 `dsh.sessions.current` 恢复选择。该键缺失时，preload 可用当前工程最近的未归档非空历史初始化；保存值为空选择时，DSH 按正常工作区连接流程打开或准备空白会话。保存的是空白或已归档会话时，恢复优先选最近的可见非空历史。会话归档和目标切换见 [Coding 协议与历史](desktop-protocol.md#查询与限额)。

## 用户终端

PTY、shell 选择、标签隔离、重连和进程树清理见[安全页的终端契约](../security.md#文件与执行)。

## 本机设置与数据

语言、主题、字号、字体和 Enter 行为由 Main 存在用户级 `<home>/preferences.json`。「环境」将 Pi 目录写入 `uiEnvironment.agentDir`，重启 Host 后由 Main 以 `MCU_PI_AGENT_DIR` 注入。该目录供凭据、模型目录和全局 Prompt 模板共用。模板由 Main 管理全局 `prompts/` 和工作区 `.pi/prompts/` 的 Markdown 文件。DSH `commands/list` 暴露模板名，Pi 在发送模型请求前展开参数。

终端设置保存 `uiTerminal.shell` 和 `uiTerminal.scrollbackLines`，供 Main 创建 PTY 和 renderer 配置 xterm。Windows 终端自动模式依次查找 cmd、Windows PowerShell 和 PowerShell 7。通知设置保存于 `uiNotifications`。Renderer 按当前活动会话的最终结算发送一次通知，区分正常、失败、截断和取消。旧快照只报告会话结束。待审批命令单独通知。Main 使用 Electron 原生通知，在窗口前台时抑制，点击恢复并聚焦窗口。Windows 应用标识为 `cn.mcustudio.harness`。

「数据与存储」显示本机数据根、分类和分区占用。清理缓存只删除 `cache/`。工作区数据列表包括未分组工作区。删除工作区数据保留登记，清理会话状态、权限、信任、知识绑定与输入框草稿。导入先校验归档，再独占停机并等待 Host 退出。导入和重置前自动备份至 `backups/`，完成后需要重启。重置也清理失败恢复留下的临时目录。备份与授权范围见[安全](../security.md#凭据与私有数据)。
