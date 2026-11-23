# 第三方来源

本 Skill 的阶段划分、判断规则和模板组织参考了以下资料。当前目录的文字为重新编写，未复制参考项目的代码、脚本或大段正文。

## 1. 用户提供的《嵌入式AI开发流程》

- 来源：用户提供的本地参考材料（未随包分发）。
- 用途：参考“需求分析 → 硬件选型 → 功能拆解 → 电路搭建 → 模块编程 → 功能联调”的六步组织方式，以及模块卡、选型表、接线表和案例的呈现方式。
- 许可证：该目录下未发现 LICENSE/COPYING/NOTICE 文件。
- 处理：只参考流程结构和产物类型；本目录的正文、表格和示例均为重新编写。若后续需要复制其模板或正文，必须先确认来源和授权。

## 2. wedsamuel1230/embedded-engineering-skills

- 仓库：https://github.com/wedsamuel1230/embedded-engineering-skills
- Commit：`869710ec3b9a40a4f14615b68ca1f1d3dfc88323`
- 许可证：MIT
- 参考文件：
  - `skills/embedded-project-loop/SKILL.md`
  - `skills/wiring-safety-check/SKILL.md`
  - `skills/hardware-tdd/SKILL.md`
  - `skills/board-selection/SKILL.md`
- 采用位置：
  - `SKILL.md`：工作循环、单一目标、证据边界；
  - `references/wiring.md`：电源/地、电平、电流、上拉和保护检查；
  - `references/module-development.md`：静态/主机/构建/硬件/系统证据阶梯；
  - `references/selection.md`：硬约束、候选淘汰、调试与恢复条件。
- 使用方式：方法参考，未复制代码或文档正文。

## 3. SensorsIot/Embedded-AI-Harness

- 仓库：https://github.com/SensorsIot/Embedded-AI-Harness
- Commit：`db6a0933075bb9ff5a99bb8e307a54b6a01af57d`
- 许可证：MIT
- 参考文件：
  - `.claude/skills/define/SKILL.md`
  - `.claude/skills/commission/SKILL.md`
  - `.claude/skills/build/SKILL.md`
- 采用位置：
  - `references/requirements.md`：原子、可证伪、可观察的验收；
  - `references/wiring.md`：按条件做最小链路验证，而不是每次接线都完整 Commissioning；
  - `references/module-development.md`、`references/integration.md`：逐需求证据、缺设备时保留未验证。
- 使用方式：方法参考，未复制代码或文档正文。

## 4. chopinfeng/awesome-hardware-skills

- 仓库：https://github.com/chopinfeng/awesome-hardware-skills
- Commit：`93b8983a7a6916c3c276aae90107f21da7b2e40b`
- 许可证：CC0 1.0 Universal
- 参考文件：`EVALS.md`（L0/L1/L2 验证分级）、`README.md`（验证分级说明）
- 采用位置：`references/module-development.md`（先确认测试能识别失败；按需求选择证据层级）、`references/integration.md`（用与验收现象相符的证据下结论）
- 使用边界：L0/L1/L2 是硬件 Skill 的评估规范；“只有实板才算通过”只适用于实板验收。产品流程按每条需求需要的证据判断结论，不把 L2 当成所有需求的通用门槛。
- 使用方式：术语和评估框架参考，未复制目录条目正文。

## 5. AlonRR/mcu-workflow

- 仓库：https://github.com/AlonRR/mcu-workflow
- Commit：`d45df4c354df9ef9f246756b1ea93b4b3a48ca2d`
- 许可证：MPL-2.0
- 参考文件：
  - `agents/skills/hil-test/SKILL.md`
  - `agents/skills/orchestrator/SKILL.md`
- 采用位置：
  - `references/integration.md`：先确认链路/测试台可用，再区分偶发异常和可复现功能失败；缺少测试设备时标记未验证/blocked；
  - `references/module-development.md`：设备身份和端口不猜，按实际工具结果记录。
- 使用方式：方法参考，未复制代码或文档正文。MPL-2.0 是文件级 copyleft；本目录未复制其文件。

## 6. mh-mansouri/embedded-iot-mentor

- 仓库：https://github.com/mh-mansouri/embedded-iot-mentor
- Commit：`96e4e42822e375f9e5272d7f200dd3dc7a2c43f4`
- 许可证：MIT
- 参考文件：`embedded-iot-mentor/SKILL.md`
- 采用位置：
  - `references/requirements.md`：MVP 优先、只问缺失信息、功能取舍；
  - `references/selection.md`：主方案 + 替代、可采购性、reject bar。
- 使用方式：方法参考，未复制文档正文。

## MIT 许可证文本

以下 MIT 来源共同适用本许可证文本：

- Copyright (c) 2026 Samuel F.
- Copyright (c) 2026 Sensors IoT
- Copyright (c) 2026 Mahdi Mansouri

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## CC0 1.0

`chopinfeng/awesome-hardware-skills` 使用 CC0 1.0 Universal。该许可证不要求署名；本文件仍记录来源以便追溯。
