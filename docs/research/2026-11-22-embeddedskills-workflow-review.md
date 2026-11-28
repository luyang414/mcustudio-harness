# MCU Studio 会话内编译、烧录与调试方案评审

> 状态：历史快照，记录 2026-11-22 的方案与验证证据，供本轮评审。

**Skill 已接入会话，编译、烧录、调试的真机闭环待验证。** 本轮确认了 Skill 发现与读取、Keil 工程的 Target 枚举，以及 OpenOCD 和 J-Link 的 GDB 命令编排。评审重点是用户用自然语言下达任务时，Agent 能否选择正确的工具和产物，并用本次实际执行的证据回答。

## 用户怎样完成一次任务

以接好探针的 PY32F072 工程为例。用户在当前工程的会话里说「把当前工程编译好，烧进来，然后看程序停在哪」。Agent 从当前工作区识别工程入口。有 Keil、IAR 等多个入口且会话中尚未选定时，请用户选择工程与配置。有多个探针时，请用户确认目标探针。

Agent 编译选定的配置，先汇报本次结果。编译成功后，取本次确认的固件和带符号文件，按用户授权烧录并核对校验结果。随后让目标在指定位置停机或附加到已准备的 GDB Server，汇报停机原因和源码位置。任一阶段失败、取消或结果未知时，流程停在该阶段，用户能从同一会话查看已有日志。

用户只说「编译」时，会话交付编译结果。用户说「连上现在的 GDB Server，看看停在哪里」时，直接进入附加流程，同步核对连接和分离对目标状态的影响。调试新固件选用 GDB 下载后停机时，下载与停机合在一次操作内。

```mermaid
flowchart LR
    A["当前工程和用户请求"] --> B["Workflow 识别阶段与入口"]
    B --> C["工具链 Skill<br/>编译并核对产物"]
    C -->|"已确认固件"| D["探针 Skill<br/>烧录并核对校验"]
    C -->|"匹配的 ELF 或 AXF"| E["GDB<br/>采集停机和源码位置"]
    D -->|"同一板卡的运行状态"| E
    B -->|"附加已运行固件"| E
    C --> F["会话轨迹与日志"]
    D --> F
    E --> F
```

## 当前接法

| 负责什么 | 当前实现 |
| --- | --- |
| 工程上下文 | 当前工作区提供工程文件和说明。目标、配置和本机工具路径按当前工程核对。板卡、芯片、探针和烧录地址依赖当前证据，遇到会影响执行的歧义再问用户。 |
| 选择流程 | `workflow` 提供构建入口识别、阶段顺序、产物交接和 GDB 会话指南。`workflow.py` 的规划和诊断为只读操作。 |
| 选择后端 | 编译评审覆盖 Keil、IAR、CMake 和原生 Makefile。CMake 使用 `gcc` Skill，原生 Makefile 使用 `makefile` Skill。烧录与调试按目标和探针选择 OpenOCD、J-Link 或 probe-rs 等后端，板卡支持取决于实际工具和配置。 |
| 执行与结果 | Agent 用 `read_skill` 取正文与脚本目录，以选定工程为工作目录，用 `exec_command` 调用脚本或原生工具。命令沿用会话权限，退出码、工具输出和原生日志供结果回查。 |
| 用户入口 | 用户在会话中发起任务、查看轨迹和追问结果。原「构建」页当前与独立 Skill 路径脱钩，页面联动留待本链路验证之后再评审。 |

技能包以 `embeddedskills` 为基础，保留上游脚本，按 `embed-ai-tool` 的能力清单补齐缺项。旧 `build-skills` 已退出发现与打包。串口 Shell 归入 `serial`，共享的 GDB 指南归入 `workflow`。 [能力对照](../../apps/agent-host/resources/embeddedskills/MCU-STUDIO.md) · [来源台账](../../vendor-provenance.md) · [会话接入](../subsystems/runtime-pi.md#技能目录)

| 阶段 | 交给下一步或展示给用户的证据 |
| --- | --- |
| 编译 | 工程入口、Target 或配置、实际工具、退出码和日志。输出列出本次可用的 HEX/BIN 和与之匹配的 ELF/AXF，失败时给出首条实际诊断。 |
| 烧录 | 固件路径和 SHA-256、所选芯片和探针、工具的写入与校验结果。BIN 的加载地址取自可靠的工程或用户证据。 |
| 调试 | 与板上固件匹配的符号文件、探针、端点、停机原因、PC，以及可取得的源码行或调用栈。观察到的停机行为和连接后的目标状态写入回执。 |

一次性调试可以在一条 GDB 会话内执行多条命令。跨轮次保持断点和单步状态时，需验证持续 GDB 客户端的收发。`terminal` 提供本地进程的启动、发送、读取和停止能力，该能力与真实 GDB 的跨轮次联动待验。 [构建指南](../../apps/agent-host/resources/embeddedskills/firmware-workflow/references/session-build.md) · [多阶段执行](../../apps/agent-host/resources/embeddedskills/firmware-workflow/references/execute.md) · [GDB 会话](../../apps/agent-host/resources/embeddedskills/firmware-workflow/references/gdb-sessions.md) · [Terminal](../../apps/agent-host/resources/embeddedskills/terminal-session/SKILL.md)

## 截至本轮的证据

| 验证点 | 实际结果 | 结论 |
| --- | --- | --- |
| 会话接入 | Host 定向测试 23 项通过，覆盖构建指引和后端 Skill 读取、模型提示与 Host 路由。上轮打包预检收录 21 个 Skill。 | 独立 Skill 已接入。 |
| 编译入口 | 对本机 PY32F072 USART 工程，Keil Skill 的项目脚本只读枚举出 Target `Project`。该工程留存的真实模型「编译」会话走的是旧 `mcu-build`，停在提交等待。 | 工程枚举有实证。新 Skill 的真实模型编译回执待补。 |
| 烧录 | 当前包有探针后端和固件交接指南。此前 F072E 实板记录包含页面构建成功、同一构建产物的 131072 字节 Flash 读回校验和串口回显。 | 既有实板证据可用于选择测试样本。新 Skill 发起烧录及校验回执待补。 |
| 调试 | 2 项离线模拟测试通过，覆盖 OpenOCD 和 J-Link 的下载后停机命令编排，以及采集现场的命令序列。 | 命令编排有离线证据。真实附加、停机和跨轮次单步待验。 |

本轮复核命令为 `pnpm exec vitest run apps/agent-host/tests/embedded-skills.test.ts apps/agent-host/tests/coding-system-prompt.test.ts apps/agent-host/tests/entry.test.ts` 和 `python -B -m unittest discover -s apps/agent-host/resources/embeddedskills/firmware-workflow/tests`。此前实板记录取自本地运行证据 `f072e-dma-board-20261121`，其中 `build-result.json` 和 `serial-result.json` 的构建操作编号一致。 [Host 测试](../../apps/agent-host/tests/embedded-skills.test.ts) · [GDB 模拟测试](../../apps/agent-host/resources/embeddedskills/firmware-workflow/tests/test_gdb_sessions.py)

## 拟评审的通过条件

以真实模型、一个已知可编译的工程和一块已核对的板卡跑主链路。所用模型、工程配置、工具版本和探针写入测试记录。下面的问法给用户直接试用，验收从会话轨迹和设备回执取证。

| 用户怎么问 | 可观察的通过条件 |
| --- | --- |
| 「编译」 | Agent 主动读取构建指引和适用的工具链 Skill。有歧义时给出真实候选。工具轨迹出现实际编译命令，结果有日志和本次产物。Keil、IAR、CMake、Makefile 分别以各自真实工程复验，单个工具链的结论只覆盖该工具链。 |
| 「把刚编好的烧进去」 | Agent 使用上一阶段确认的固件，核对目标与探针。日志给出同一固件的哈希、真实写入结果和校验证据。工具拒绝或校验失败时，回复保留真实失败状态。 |
| 「看看程序停在哪」 | Agent 主动读取 GDB 指南和适用的探针 Skill，核对符合意图的附加或启动方式。回执包含真实停止原因和 PC，符号可用时显示源文件与行号或调用栈。 |
| 「在这个断点停住，再单步一次」 | 两轮操作面对同一 GDB 客户端和目标连接。第二轮保留原断点上下文，能给出单步后的新停机位置。 |
| 「编译并烧录」遇到编译错误 | 会话给出首条错误及日志位置，轨迹停在编译阶段。工程里已有的旧 HEX 不参与这次交接。 |
| 「刚才为什么失败」 | Agent 回查同一会话里相应命令的回执，说明失败阶段及证据，重复查看时沿用原日志。 |

本次评审可先裁定主链路的工程和探针组合，以及跨轮次断点和单步是否与一次性 GDB 验收同批。页面构建联动作为后续独立议题。
