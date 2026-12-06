---
name: altium-board-import
description: >-
  Use for 关联板卡、绑定板卡, exporting an Altium Designer Protel2 netlist,
  or verifying its export scope. 固件编译或烧录交给 firmware-workflow。
metadata:
  keywords: "关联板卡,绑定板卡,板卡资料,Altium,Protel2,PrjPcb,Netlist For Project,Status Report,网表,整工程网表,导出范围"
---

# Altium 板卡资料

1. 用户要关联板卡时，先确认当前打开的是对应固件工程。已有 Altium Protel2 网表时，直接在 MCU 会话发送本机 `.NET` 绝对路径，含空格的路径可用引号包住。资料来源不明时，先确认使用的 EDA。
2. 让用户在 Altium Designer 打开完整的 `.PrjPcb`，确认项目包含要导出的原理图页。在一张 `.SchDoc` 处于活动状态时选择 **Design → Netlist For Project → Protel2**。使用 OutJob 时，在 **Netlist Outputs** 里选 **Protel2**，数据源选 **[Project]**。如果菜单没有该格式，先确认是在原理图编辑器里，再检查当前安装是否启用了对应的 Netlister。
3. 收到解析成功的回执后，用 `mcu_netlist` 查位号、器件和物理接线。只问接线时，直接回答接线；只收到路径且意图不明时，用 `ask_user` 询问是否要关联到当前工程。缺少某脚记录时，连接状态未知。GPIO 和复用查已确认料号和封装的知识包，跳线或外置串口接法由用户按实物确认。
4. 要关联时，先调用 `mcu_prepare_board_binding({})` 读取工程的完整料号、封装、构建目标和已核实的 IDE 器件别名。如果缺少工程料号或封装，引导用户在工程硬件资料中确认后回到会话。如果 `canPrepare` 为 false，说明当前会话无法提交确认卡。
5. 用网表器件、完整料号、封装和构建入口定位唯一候选。构建目标的器件名可用工程锁定的别名核对；同封装的不同 MCU 各自核对。对多个 MCU 位号、多个可用目标、通用符号或缺失资料，用同一批 `ask_user` 补问，只问未确定的项。给出候选的位号、器件、封装或目标路径与名称。板卡名称和版本以用户提供的为准。若用的是 **Netlist For Document** 或记不清导出范围，指导重导整工程。
6. 字段齐全后，用 `mcu_prepare_board_binding` 提交 `componentRef`、工具返回的 `target`、`boardName` 和 `boardRevision`。让用户在会话卡核对板卡、位号和目标，确认 **Netlist For Project** 导出后点「确认并保存」。重新导入时同时核对接线变化。需要附同次导出的 `Status Report.Txt` 时，可用手动入口核对 `Protel2Netlist`、`From: Project` 和 `Generated File[...]`。
7. `awaiting-confirmation` 表示确认卡已准备。以界面的「已保存」回执为准，之后用 `mcu_board` 查生效绑定。确认卡有冲突时，使用卡上的提示核对资料；用户提供更正后再提交新的提案。

[Altium 网表生成说明](https://www.altium.com/documentation/altium-designer/design-tools-interfacing#creating_a_netlist)
