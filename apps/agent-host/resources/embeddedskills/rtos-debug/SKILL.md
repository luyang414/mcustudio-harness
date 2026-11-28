---
name: rtos-debug
description: Inspect FreeRTOS, RT-Thread, and Zephyr task, stack, and scheduling state through GDB or existing evidence. Identify a candidate RTOS from ELF symbols and investigate FreeRTOS queues, mutex waits, and suspected deadlocks. Do not use without RTOS evidence; use the matching probe or serial Skill for plain crashes and console logs.
metadata:
  keywords: "FreeRTOS,RT-Thread,Zephyr,任务,栈,调度,死锁,队列,互斥锁,GDB,崩溃"
---

# RTOS 调试

收集与运行固件匹配的 ELF、RTOS 版本与内核配置、目标、探针和 GDB Server 端点。用 `rtos_evidence.py identify` 读取已保存的已定义符号清单，离线识别候选内核。若符号已剥离或匹配到多个内核，结合实际参与链接的源码和构建配置确认运行的内核。

在线枚举任务需要已启动的 GDB Server 并启用兼容的 RTOS 感知插件，也可以依据对应版本的内核数据结构显式读取。结合服务端的线程感知诊断和 GDB 输出判断，部分服务只暴露处理器核心或硬件上下文。连接或暂停可能影响调度和时序。尽量保留已经停机的现场。

用 `read_skill` 读取 `firmware-workflow` 的 `references/gdb-sessions.md`，核对探针连接与停机方式。

任务枚举、栈填充值以及队列和等待关系见 [GDB 与内核取证指南](references/gdb-evidence.md)。

汇报内核及版本依据、目标停止原因、服务器线程感知状态、任务标识和回溯，逐项注明缺失字段。估算栈用量时记录地址范围、增长方向、填充模式和对应转储。调查疑似死锁时记录任务等待的对象和对象持有者，标明尚未查明的等待关系。单次阻塞任务快照只反映采集时刻的状态。
