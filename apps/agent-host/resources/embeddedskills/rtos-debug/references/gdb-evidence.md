# 用 GDB 和已保存的产物检查 RTOS

## 准备环境并列出任务

使用带完整符号的固件 ELF 和兼容的 GDB。使用 OpenOCD 时，确认已安装的服务端包含对应的 RTOS 感知驱动，且目标配置在初始化前选中了它。例如，可在目标的 `configure` 命令中使用 `-rtos FreeRTOS` 或 `-rtos Zephyr`。对于 RT-Thread，检查已安装版本是否包含对应驱动及其准确的类型名。对于 SEGGER，检查已安装的 GDB Server 附带哪些 RTOS 插件以及支持的内核版本。若服务端提供 `-rtos` 选项，通过其原生 CLI 传入匹配的插件路径。包内的 J-Link 脚本没有插件参数。按实际使用的移植层和构建核对插件初始化和所需符号。

用 `read_skill` 加载 `firmware-workflow`，再读它的 `references/gdb-sessions.md`，附加到已核对的服务端。在目标停机时，通过同一 GDB 会话采集以下结果。

```gdb
info threads
thread apply all bt 8
thread 2
info registers pc sp
bt
```

将 `2` 替换为列表中的 GDB 线程 ID。记录每个 GDB ID、显示名称、插件提供的状态、栈帧以及回溯错误。GDB ID 可能与内核对象地址不同，需结合内核证据确认任务名或 ID。只列出一行时，可能只有一个任务，也可能是服务端未启用 RTOS 感知、调度器尚未初始化，或只提供核心上下文。结合服务端诊断和内核状态判断。SMP 目标还需记录采集涉及的每个核心的停机状态。

## 读取内核数据

用 `ptype` 和匹配 ELF 的符号核对下文的类型名及字段布局。调试信息提供对象地址时，可按该地址检查内存。优化或剥离符号后，缺失的类型和符号可能导致手工枚举不可用。只使用读取表达式，避免从 GDB 调用目标函数。

| 内核 | 任务与栈证据 | 队列与等待证据 |
|---|---|---|
| FreeRTOS | 用 RTOS 感知驱动，或根据对应版本的源码和移植层检查调度器链表及 `TCB_t`。根据 TCB 和实际分配确认任务名、栈边界及增长方向。当前栈指针与保存的上下文指针可能含义不同。 | 先核对队列或互斥锁句柄，再查看当前版本的 `Queue_t` 字段和等待链表。 |
| RT-Thread | 用可用的 RTOS 感知驱动，或检查已知的 `struct rt_thread` 对象及当前版本的线程对象链表。依据实际布局核对 `stat`、`sp`、`stack_addr` 和 `stack_size`。 | 有对应构建的 IPC 对象证据时可结合解读。本流程提供任务与栈检查。 |
| Zephyr | 用可用的 RTOS 感知驱动，或检查已知的 `struct k_thread` 对象。线程枚举和栈边界取决于 `CONFIG_THREAD_MONITOR`、`CONFIG_THREAD_STACK_INFO` 等构建选项。核对架构相关保护区、保留空间和对应的特权栈。 | 有对应构建的内核对象证据时可结合解读。本流程提供任务与栈检查。 |

已知 RT-Thread 任务地址时，先执行 `ptype struct rt_thread` 和 `set $task = (struct rt_thread *) ADDRESS`，再按该构建的实际布局读取 `$task->parent.name`、`$task->stat`、`$task->sp`、`$task->stack_addr` 和 `$task->stack_size`。已知 Zephyr 任务地址时，使用 `ptype struct k_thread` 和 `set $task = (struct k_thread *) ADDRESS`，读取 `$task->base.thread_state`。若构建已配置相应字段，再读取 `$task->stack_info.start` 和 `$task->stack_info.size`。任务地址从匹配构建的符号或内核链表确定。这些操作提供选定任务的证据。枚举整个系统时需要已核对的对象链表或 RTOS 感知驱动。

使用 FreeRTOS 时，先用 `ptype Queue_t` 核对布局，并确认 `queue_handle` 是选定且已初始化的句柄，再查看队列占用和阻塞的接收者或发送者数量。符号名以实际 ELF 为准。

```gdb
ptype Queue_t
set $queue = (Queue_t *) queue_handle
print $queue->uxMessagesWaiting
print $queue->uxLength
print $queue->uxItemSize
print $queue->xTasksWaitingToReceive.uxNumberOfItems
print $queue->xTasksWaitingToSend.uxNumberOfItems
```

依据当前版本的实现、分配或注册信息核对对象类型。队列、信号量和互斥锁需要结合类型信息区分，消息计数只反映数量。对已确认的互斥锁检查持有者字段，常见字段为 `$queue->u.xSemaphore.xMutexHolder`，并按实际链表布局将等待项映射到 TCB。遍历链表时以已核对的节点数为上限，遇到异常指针或重复访问即停止。注册名称只存在于启用了对应配置且已注册的对象。若无注册表，则使用命名句柄或经其他证据核对的对象地址。

调查死锁时，记录每个等待者、等待的互斥锁、持有者、超时或取消条件。经核对的持有与等待关系构成环时，可作为循环等待的证据。诊断死锁前，确认等待持续存在，排除超时、暂停、调度饥饿以及采样时仍在发生的状态切换。持有者未知、元数据缺失或仅部分核心停机时，标记证据缺口。

## 离线识别候选内核与估算栈用量

用匹配工具链的 GNU nm 导出 POSIX 格式的已定义符号。以核对过的 nm 可执行路径作为 command，以 ["--format=posix", "--defined-only", "build/firmware.elf"] 作为 args。从工具回执取完整 stdout，保存为工作区内的 UTF-8 文本 firmware-symbols.txt，stderr 单独保留。再用 Python 3.10+ 执行下方参数数组。示例中的 `<skill-dir>` 取自 `read_skill(name="rtos-debug")` 回执的 `Directory`。用工程目录作为工作目录，将脚本的绝对路径作为独立参数传给 Python。 [取证脚本](../scripts/rtos_evidence.py)

~~~json
["-B", "<skill-dir>/scripts/rtos_evidence.py", "identify", "firmware-symbols.txt"]
~~~

JSON 会列出匹配的特征符号和候选内核。若有多个匹配、无匹配或符号清单为空，结合构建证据确认。特征符号可表明相应代码参与链接，内核是否启动需要其他证据。

若移植层和配置已确认启用了栈填充且已知填充字节，从调试数据或构建产物确定可用栈边界，排除保护区和保留区。在目标停机时用 `dump binary memory stack.bin LOW HIGH` 导出获授权的地址范围，上界不包含在内。也可使用恰好包含该范围的已有文件。记录原始转储标识。

```sh
python -B "<skill-dir>/scripts/rtos_evidence.py" stack-fill stack.bin --size 1024 --growth down --fill 0xa5
```

将示例中的大小和填充值替换为实际可用栈大小、移植层规定的栈增长方向和已核对的字节值。脚本从栈的未使用端统计连续填充字节。向低地址增长时从低地址端统计，向高地址增长时从高地址端统计。结果为估算。未写入的保留字、恰好等于填充值的数据以及关闭栈初始化都会影响解读。匹配字节数为零时，可能是栈耗尽、边界错误或填充值有误，需结合其他证据。多次可比采样时保留观测到的最小剩余填充量。判断溢出时，应核对内核或硬件给出的溢出证据。

脚本成功时输出 JSON。输入格式错误、选项无效或转储长度不符时，脚本以非零值退出并在 stderr 给出错误。若 RTOS 感知不可用、连接失败或内存无法读取，附上对应的服务端或 GDB 输出。保留已有证据，注明无法检查的任务、栈范围或等待关系。
