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
3. 收到会话预览回执后，按用户的问题用 `mcu_netlist` 查器件和物理接线。需要绑定时，指引用户点会话输入框旁的「关联板卡」，表单直接打开这份预览。有同次导出的 `Status Report.Txt` 时可附在确认表单中，核对 `Protel2Netlist`、`From: Project` 和 `Generated File[...]`。没有报告时，请用户确认使用的是 **Netlist For Project**。若用的是 **Netlist For Document** 或记不清导出范围，指导重导整工程。
4. 让用户补齐板卡名称和版本，核对构建目标与板上 MCU 位号。完整料号和封装不明确时，引导使用表单里的「确认 MCU 与封装」，再返回同一网表。缺少某脚记录时，连接状态未知。GPIO 和外设复用查已确认型号和封装的知识包，跳线或外置串口接法由用户按实物确认。
5. 重新导入时，提醒用户核对 MCU 位号、型号和物理脚的接线变化。让用户点击「确认并保存」，以表单的「已保存」回执为准。Studio 将网表和可选报告复制到固件工程内，用户可回原会话说「继续」或在该工程新开会话。

[Altium 网表生成说明](https://www.altium.com/documentation/altium-designer/design-tools-interfacing#creating_a_netlist)
