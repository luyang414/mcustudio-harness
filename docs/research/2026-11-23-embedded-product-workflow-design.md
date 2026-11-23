# Embedded Product Workflow V1 设计与评审稿（Review 1 快照）

> 状态：历史快照，记录 2026-11-23 的 V1 设计、复用边界与 Review 1 结论。非规范；实现与当前约束以代码、Skill 和 `docs/subsystems/` 为准。
>
> Review 2 说明：`stale` 作为计算态、`required_dimensions`、任务重试链、板级资源聚合、Requirement/Interface revision、宿主签名 Approval、`local.json`、Commissioning、模块 scope 和 `safety blocker affects` 已在 `apps/agent-host/resources/embeddedskills/embedded-product-workflow/` 的 Review 2 文档中最终确认。本文档中的 `device_connections` 等字段保留为 Review 1 记录，不再作为实现依据。

本文档回答一个问题：MCU Studio 如何把“从产品想法到可运行样机”的研发过程编排起来，同时不重复建设已有的芯片知识、构建、烧录、调试能力。

## 1. 结论

V1 不做“六阶段全局状态机”，也不做完整工作流引擎。

V1 交付：

- 一个产品级入口 Skill：`embedded-product-workflow`；
- 一套产品状态模型：里程碑、模块任务板、证据与版本关系；
- 一个轻量校验/记录器：`product_state.py`；
- 复用现有能力 Skill 和 MIT 参考内容；
- 一个 PY32F072-STK 垂直切片；
- 不新增 build、flash、serial、driver、knowledge 能力。

核心原则：

1. 流程 Skill 只做编排，不实现芯片知识、构建、烧录、调试。
2. Manifest 是唯一机器可读状态中心，但不是唯一工程产物。
3. 六阶段是人类可见的生命周期，不是执行锁；第 4、5 步按模块交错。
4. 模块状态由任务和证据计算，不手工维护一条线性状态链。
5. 证据按版本和依赖失效，不做全局 stale。
6. 门禁由脚本计算，不能由 AI 自行声明 `open`。
7. 用户确认物理操作不等于硬件验证通过。
8. 安全阻断项不可 waiver。
9. 知识事实必须进入需求、选型、架构和接线，缺失就明确 `unknown`。
10. 能复用现有 Skill 和 MIT 内容就复用，不重复造。

## 2. 分层与边界

```text
产品想法
  ↓
[流程层] embedded-product-workflow
  里程碑 / 模块任务板 / 证据 / 版本 / 下一步
  ↓ 调用
[能力层] 需求与架构 / 选型 / 接线检查 / 硬件测试 / 构建 / 烧录 / 调试 / 串口
  ↓ 查询
[知识层] mcu_knowledge + 后续按厂商拆分的知识 Skill
  ↓ 执行
[工具层] exec_command / 探针 / 串口 / 文件
```

| 层 | 负责 | 不负责 |
|---|---|---|
| 流程层 | 产品目标、里程碑、任务、证据、回退、下一步 | 芯片事实、引脚复用、编译、烧录 |
| 能力层 | 选型、接线检查、硬件测试、构建、烧录、调试、串口 | 产品生命周期决策 |
| 知识层 | 芯片、板卡、SDK、引脚、时钟、DMA、IRQ 事实 | 阶段推进 |
| 工具层 | 执行命令、操作探针、读写文件 | 业务判断 |

仍需保持单主 Agent；只读子智能体只作为可选的门禁复核，不作为每阶段必需。

## 3. 复用策略

### 3.1 直接使用，不改

| 能力 | 现有 Skill |
|---|---|
| 工程发现、构建规划、诊断 | `workflow` |
| Keil 构建 | `keil` |
| CMake/GCC 构建 | `gcc` |
| 烧录/复位 | `pyocd`、`openocd`、`jlink`、`probe-rs` |
| 串口观测 | `serial` |
| 逻辑分析 | `logic-analyzer` |
| 芯片事实、引脚、时钟、资源 | `mcu_knowledge`、`mcu-peripheral-config`、`mcu-clock-tree` |
| 代码/内存分析 | `static-analysis`、`memory-analysis` |
| 调试 | `rtos-debug`、GDB 相关 Skill |

### 3.2 复用内容，做最小改造

| 来源 | 许可 | 复用内容 | 改造要求 |
|---|---|---|---|
| `wedsamuel1230/embedded-engineering-skills` `embedded-project-loop` | MIT | goal / next-todo / evidence / resume / physical gate | `.arduino/` 改为 `.mcu-project/`；删除 Arduino 专用脚本和 contract 引用 |
| 同上 `wiring-safety-check` | MIT | 电源轨、电平、电流、上拉、保护、安全默认态 | 删除 ESP32/Arduino 具体事实，只保留通用电气检查方法 |
| 同上 `hardware-tdd` | MIT | host/simulation/build/target/system 测试分层 | 删除 Wokwi/Arduino 依赖，按实际 MCU/工具链调整 |
| 同上 `board-selection` | MIT | 硬约束、候选淘汰、决策理由 | 不复用板卡库；具体事实交给知识层 |
| `SensorsIot/Embedded-AI-Harness` `define` | MIT | 原子化、可证伪需求、verification contract | 从完整 FSD 框架中抽取需求质量规则，不复制测试台 |
| 同上 `commission` | MIT | 先证明板子/接线/链路，再测产品 | 去掉 ESP32 测试台实现，保留 forward-path 检查方法 |
| `FreakStudioCN/MicroPython_Skills_EN` | MIT | Manifest 唯一交接、`phase_complete`、checkpoint | 只复用协议模式，不复用 MicroPython 实现 |
| `luckiday/vibe-hardware` `vibe-plm` | MIT | 一个产品 Manifest、接口合同、revision、自包含校验器 | 只复用模式，不复制 YAML/PCB/CAD 代码 |
| `chopinfeng/awesome-hardware-skills` | CC0 | L0 静态 / L1 模拟 / L2 真实硬件验证分级 | 作为证据术语和评估框架 |

### 3.3 只借架构，不复制

| 来源 | 许可状态 | 处理 |
|---|---|---|
| `Tansuo2021/ADtoKeil` | README 标 AGPL-3.0，LICENSE 文件实际是 GPL-3.0，存在声明不一致 | 标记 `license_discrepancy`；只借鉴薄编排和状态枢纽思想，不复制代码或文本，等上游澄清后再评估 |
| `copperheadhq/copperhead` | Apache-2.0 | 只借鉴 brief 预算/约束、spec-gated in、verification-gated out；不复制 KiCad/TS 实现 |
| `brunofbloq/embedded-agent-skills` | 未声明许可 | 仅参考 architect → developer → qa 的评审思路，不复制 |

### 3.4 来源登记

新增：

```text
embedded-product-workflow/references/THIRD_PARTY_NOTICES.md
```

记录原仓库 URL、固定 commit、原文件路径、许可证、修改说明、MIT 版权和许可声明原文、CC0 说明，以及 ADtoKeil 的许可证不一致说明。不能只在内部写一句“参考了某项目”。

## 4. 状态模型

### 4.1 三层状态

```text
生命周期里程碑：人类导航，可独立计算 readiness
模块任务板：真实执行状态，按任务维度正交
证据/版本关系：判断结果是否仍然有效
```

### 4.2 生命周期里程碑

| 里程碑 | 用户可见阶段 | 说明 |
|---|---|---|
| `requirements` | 需求设计 | 需求基线 |
| `selection` | 硬件选型 | 目标、固件工程、硬件模块基线 |
| `architecture` | 系统设计与功能拆解 | 模块、接口、资源、验证用例 |
| `wiring` | 电路搭建 | 按模块推进，不是全局锁 |
| `module` | 单模块编程 | 按模块推进，可与 wiring 交错 |
| `integration` | 功能联调 | 系统场景验证 |

每个里程碑计算为：

```text
not_started | in_progress | ready | blocked | stale
```

项目没有全局 `current_stage` 锁，只有：

```json
"workflow": {
  "current_focus_task_id": "T-OLED-02",
  "blockers": []
}
```

### 4.3 模块任务维度

模块不维护单一 `state`，而是五个正交维度：

| 维度 | 状态 |
|---|---|
| Wiring | `not_applicable` / `not_started` / `in_progress` / `blocked` / `done` / `waived` |
| Implementation | 同上 |
| Build | 同上，另有 `failed` |
| Flash | 同上，另有 `failed` |
| Verification | 同上，另有 `failed` |

模块汇总状态由任务和有效证据计算：

```text
not_started | in_progress | blocked | stale | verified | waived
```

规则：

- 纯软件模块可以没有 Wiring，维度为 `not_applicable`。
- Wiring `done` 必须有当前接线版本的确认。
- Build `done` 必须有当前 build 证据。
- Flash `done` 必须有当前 flash 证据。
- Verification `done` 必须有满足验收合同的当前证据。
- 任一任务 `failed`/`blocked`，模块汇总为 `blocked`。
- Verification 完成但证据 stale，模块汇总为 `stale`。
- 用户确认“接好了”只让 Wiring 变为 `done`，不会让 Verification 通过。

### 4.4 任务唯一来源

`tasks[]` 是唯一任务源。

```json
{
  "id": "T-OLED-02",
  "title": "编译并烧录 OLED 测试程序",
  "kind": "build",
  "status": "in_progress",
  "owner": "agent",
  "module_id": "M2",
  "target_id": "T1",
  "fw_id": "FW1",
  "depends_on": ["T-OLED-01"],
  "evidence_ids": [],
  "confirmation_id": null,
  "blocked_reason": null
}
```

- `workflow.current_focus_task_id` 只指向一个任务。
- 不在模块上重复维护 `next_action`。
- 任务状态：`not_started / ready / in_progress / blocked / done / failed / stale / waived`。
- 任务类型：`wiring / implementation / build / flash / verification / integration / decision / procurement`。

## 5. Manifest Schema

路径：`.mcu-project/manifest.json`。

### 5.1 顶层结构

```json
{
  "schema": "mcu-product/1",
  "revision": 3,

  "project": {},
  "targets": [],
  "firmware_projects": [],
  "device_connections": [],

  "requirements": [],
  "constraints": [],
  "knowledge_facts": [],
  "unknowns": [],
  "decisions": [],

  "hardware": { "modules": [] },
  "architecture": {
    "modules": [],
    "interfaces": [],
    "resources": {}
  },

  "wiring": { "revisions": [] },
  "verification": { "cases": [] },
  "evidence": [],
  "confirmations": [],
  "safety_blockers": [],
  "tasks": [],

  "workflow": {
    "current_focus_task_id": null,
    "blockers": []
  }
}
```

### 5.2 三个对象必须分开

`targets[]` 保存硬件目标：

```json
{
  "id": "T1",
  "name": "主控板",
  "board": "PY32F072-STK",
  "board_revision": "A",
  "mcu": "PY32F072xB",
  "package": "LQFP48",
  "power": {
    "rails": [{"name": "3V3", "voltage": "3.3"}]
  },
  "revision": 1,
  "current_board_wiring_revision": null
}
```

`firmware_projects[]` 保存固件工程和构建配置：

```json
{
  "id": "FW1",
  "name": "主控固件",
  "path": ".",
  "target_id": "T1",
  "build_system": "keil",
  "build_config": "Debug",
  "toolchain": "keil",
  "revision": 1,
  "current_build_id": "B12",
  "current_artifact_sha256": "…",
  "current_build_config": "Debug",
  "current_sdk_version": "PY32F0xx_DFP_1.2.7"
}
```

`device_connections[]` 保存实际连接，可随会话变化：

```json
{
  "id": "C1",
  "target_id": "T1",
  "probe": "cmsis-dap",
  "serial": "COM10",
  "device_id": "…",
  "last_seen": "2026-11-23T12:00:00+00:00"
}
```

### 5.3 Requirement

```json
{
  "id": "R1",
  "statement": "OLED 显示当前温湿度",
  "priority": "must",
  "fw_id": "FW1",
  "acceptance": {
    "stimulus": "上电并等待 2 个采样周期",
    "expected": "OLED 显示温湿度，温度与参考温度计误差不超过 1 摄氏度",
    "required_evidence": ["hardware"],
    "tolerance": "±1C",
    "failure": "无显示或误差超限"
  },
  "status": "accepted",
  "safety_critical": false,
  "case_ids": ["V1"],
  "fact_refs": ["F1"],
  "unknown_refs": []
}
```

- `required_evidence` 是数组，由需求自己声明。
- 不强制所有 Must 都有 `system` 证据。
- 纯 GPIO 功能可以只要求 `hardware`。
- 跨模块产品场景才要求 `system`。
- `waiver` 只允许非安全项，且必须记录 reason/risk/compensation/approved_by/at。
- `waived` 不等于 `verified`。

### 5.4 Hardware module

```json
{
  "id": "HW1",
  "target_id": "T1",
  "name": "OLED",
  "model": "SSD1306",
  "module_revision": "0.96寸-I2C-3.3V",
  "interface": "I2C",
  "supply": "3.3V",
  "source": "datasheet",
  "status": "confirmed",
  "unknown_refs": []
}
```

### 5.5 Architecture module

```json
{
  "id": "M2",
  "target_id": "T1",
  "fw_id": "FW1",
  "name": "OLED 显示",
  "depends_on": ["M1"],
  "requirements": ["R1"],
  "interface": "I2C",
  "acceptance": "OLED 显示温湿度并随环境变化",
  "revision": 1,
  "current_wiring_revision": "W2"
}
```

允许纯软件模块，不强制“一个硬件一个模块”。模块边界由职责、接口和测试需要决定。

### 5.6 Wiring revision

接线是按模块的不可变快照，另有板级快照。

```json
{
  "id": "W2",
  "target_id": "T1",
  "scope": "module",
  "module_id": "M2",
  "revision": 2,
  "supersedes": "W1",
  "rails": [
    {"name": "3V3", "voltage": "3.3", "source": "board_manual"}
  ],
  "pins": [
    {
      "module_id": "M2",
      "hw_id": "HW1",
      "signal": "SCL",
      "pin": "PA5",
      "function": "I2C1_SCL",
      "source": "mcu_knowledge:…"
    }
  ],
  "checks": [
    {"kind": "level", "result": "pass", "detail": "3.3V 逻辑"},
    {"kind": "current", "result": "pass", "detail": "OLED < 20mA"}
  ],
  "confirmed": {
    "by": "user",
    "at": "2026-11-23T11:30:00+00:00",
    "evidence_ref": "C3"
  }
}
```

- 改一个引脚就生成新 revision，旧确认不继承。
- 只影响引用该模块接线版本的证据。
- 板级接线用 `scope: "board"`，`target.current_board_wiring_revision` 指向它。
- 不存在全局 `physical_confirmed: true`。

### 5.7 Verification case

```json
{
  "id": "V2",
  "requirement_ids": ["R1"],
  "module_ids": ["M2"],
  "evidence_type": "hardware",
  "stimulus": "上电并等待 2 个采样周期",
  "expected": "OLED 显示 T/H，数值随环境变化",
  "revision": 1
}
```

### 5.8 Evidence

```json
{
  "id": "E12",
  "type": "hardware",
  "result": "pass",

  "target_id": "T1",
  "target_revision": 1,
  "module_id": "M2",
  "module_revision": 1,
  "wiring_revision": "W2",
  "board_wiring_revision": "BW1",

  "fw_id": "FW1",
  "fw_revision": 3,
  "firmware_build_id": "B12",
  "firmware_artifact_sha256": "…",
  "build_config": "Debug",
  "sdk_version": "PY32F0xx_DFP_1.2.7",

  "verification_case_id": "V2",
  "source": "serial",
  "observation": "115200 8N1，OLED 显示 T=26 H=58",
  "ref": "evidence/hardware/oled-20261123.log",
  "at": "2026-11-23T12:00:00+00:00"
}
```

- 证据只能追加，不能编辑。修正用新证据加 `supersedes`。
- `hardware`/`system` 必须有 `source`、`observation`、`verification_case_id`。
- `source=confirmation` 不允许作为硬件证据。
- 证据只引用日志/截图/测量文件，不把大日志塞进 JSON。

### 5.9 Confirmation

```json
{
  "id": "C3",
  "kind": "wiring",
  "target_id": "T1",
  "wiring_revision": "W2",
  "question": "物理门禁：OLED 是否按 W2 接线并共地？",
  "response": "已按 W2 接好，3.3V 和 GND 已确认",
  "result": "pass",
  "by": "user",
  "at": "2026-11-23T11:30:00+00:00"
}
```

- 只表示用户完成了物理动作。
- 不会自动生成 `hardware: pass`。
- 只有工具/观测产生的证据才算硬件验证。

### 5.10 Safety blocker

```json
{
  "id": "S1",
  "kind": "electrical",
  "description": "5V 传感器信号直接接 3.3V GPIO",
  "target_id": "T1",
  "module_id": "M2",
  "status": "open",
  "must_resolve_before": "power_on",
  "resolution_evidence_id": null
}
```

- 安全阻断项只能 `resolved`，不能 `waived`。
- `resolved` 必须有证据，例如电平转换器、测量、改线。
- 接线检查 `level/power/current/thermal/isolation` 失败时，必须有对应 open safety blocker，否则 `validate` 报错。
- 安全阻断项开放时，wiring、module、integration readiness 都 blocked。

## 6. 证据失效规则

不使用 Git commit 作为粗粒度失效依据。

### 6.1 证据绑定

每条证据绑定它实际观察到的版本：

```text
target_revision
module_revision
wiring_revision
board_wiring_revision
fw_revision
firmware_build_id
firmware_artifact_sha256
build_config
sdk_version
verification_case_revision
```

### 6.2 失效计算

| 变化 | 失效范围 |
|---|---|
| target revision 变化 | 该 target 的证据 |
| module revision 变化 | 该 module 的证据 |
| 模块接线 revision 变化 | 引用旧接线版本的 hardware/system 证据 |
| 板级接线 revision 变化 | 引用旧板级版本的 system/hardware 证据 |
| fw revision 变化 | 该固件工程的 build/flash/hardware/system 证据 |
| build ID 或 artifact SHA 变化 | 该固件工程的 flash/hardware/system 证据 |
| build config 变化 | 该配置下的 build/flash/hardware 证据 |
| SDK version 变化 | 该 SDK 下的 build/flash/hardware 证据 |
| 无关模块或固件变化 | 不影响其他模块 |

V1 不做复杂图数据库，只做字段比较。

### 6.3 模块汇总

```text
任一任务 failed/blocked → blocked
verification done + 当前证据有效 → verified
verification done + 证据 stale → stale
有任务进行中 → in_progress
全部未开始 → not_started
非安全 waiver 批准 → waived
```

## 7. Manifest 写入机制

### 7.1 唯一写入路径

```text
AI 生成结构化变更
  → apply --dry-run
  → 展示 diff
  → 必要时用户确认
  → apply --yes [--approved-by user]
  → 原子写入 manifest
  → 追加 events.jsonl
  → validate
```

禁止模型把直接手改 manifest 作为常规路径。

### 7.2 `apply` 变更格式

```json
{
  "reason": "增加 OLED 模块并建立接线任务",
  "changes": [
    {
      "entity": "architecture_module",
      "op": "add",
      "id": "M2",
      "data": { "...": "..." }
    },
    {
      "entity": "task",
      "op": "add",
      "id": "T-OLED-01",
      "data": { "...": "..." }
    }
  ]
}
```

- `entity`：target、firmware_project、device_connection、requirement、constraint、knowledge_fact、unknown、hardware_module、architecture_module、interface、wiring_revision、verification_case、safety_blocker、task。
- `op`：`add` / `update` / `remove`。
- `evidence` / `confirmation` / `decision` 只能通过 `record` 追加，不能 `apply` 修改。
- 删除被引用实体必须被 `validate` 拒绝。

### 7.3 敏感变更

以下变更需要 `--approved-by user`：

- target；
- wiring_revision；
- requirement；
- architecture_module；
- safety_blocker；
- verification_case；
- 任何 `remove`。

普通变更需要 `--yes` 才写入。

### 7.4 并发与审计

- Manifest 顶层 `revision` 整数。
- `apply` 支持 `--expected-revision`。
- 写锁：`.mcu-project/manifest.lock`。
- 原子写入：临时文件加 `os.replace`。
- 每次成功写入追加 `events.jsonl`：

```json
{
  "event_id": "evt_…",
  "at": "…",
  "action": "apply",
  "actor": "agent|user",
  "reason": "…",
  "before_revision": 3,
  "after_revision": 4,
  "changes": [],
  "validation": {"blockers": 0, "warnings": 1}
}
```

### 7.5 目录

```text
.mcu-project/
├─ manifest.json
├─ events.jsonl
├─ goal.md
├─ next-todo.md
├─ resume-token.md
├─ artifacts/
├─ decisions/
├─ evidence/
│  ├─ static/
│  ├─ host/
│  ├─ simulation/
│  ├─ build/
│  ├─ flash/
│  ├─ hardware/
│  ├─ system/
│  └─ field/
└─ tmp/
```

## 8. 门禁计算

不提供 `gate open` 命令。

### 8.1 计算入口

```text
status   → 计算 readiness、模块板、stale、当前任务
validate → 检查 schema、引用、版本、证据、安全
```

### 8.2 各阶段 readiness

| 阶段 | ready 条件 |
|---|---|
| 需求设计 | 至少一条 Must；每条 Must 有 statement、stimulus、expected、required_evidence；状态 accepted |
| 硬件选型 | target 有 board/mcu；firmware_project 有 target；hardware module 有 model/interface/supply，未知项显式 |
| 系统设计与拆解 | 模块有 target/fw/interface/acceptance；Must 被模块或验证用例覆盖；多固件有 interfaces |
| 电路搭建 | 每个需要接线的模块有当前接线 revision；确认有效；电气检查无 fail；无 open safety blocker |
| 单模块编程 | 模块汇总不是 blocked/stale；本阶段全部模块 verified/waived 才 ready |
| 功能联调 | 每条 Must 按自己的 required_evidence 有当前证据；system 需求有 system 证据；无 open safety blocker |

- `blocked` 带 reasons。
- `stale` 带失效证据。
- `in_progress` 表示有任务在推进。
- 不再要求每条 Must 都有 system 证据。
- 安全阻断项不可绕过。

### 8.3 用户确认与独立复核

- `checker` 可以是 `self`、`subagent`、`user`。
- 只读子智能体只在需要独立复核时启动，不作为每阶段必需。
- 同会话自检必须在结果中标注 `self`，不能伪装独立复核。

## 9. 知识层契约

### 9.1 逻辑能力

```text
resolve-target
query-facts
assess-resources
assess-electrical
resolve-api
get-evidence
```

### 9.2 映射到现有能力

| 逻辑能力 | 现有能力 | V1 支持程度 |
|---|---|---|
| `resolve-target` | `mcu_knowledge` context / capabilities | 部分；板卡版本可能缺失 |
| `query-facts` | `mcu_knowledge` facts/pins/clocks/resources；`mcu-peripheral-config`、`mcu-clock-tree` | 部分，取决于知识包 |
| `assess-resources` | `mcu_knowledge` assess/facts/resources；`mcu-peripheral-config` | 部分，取决于包覆盖 |
| `assess-electrical` | MCU 侧限制来自知识层；第三方模块来自 datasheet/板卡资料/用户 | 无完整工具；缺失必须 unknown |
| `resolve-api` | SDK 文档、知识检索 | 部分 |
| `get-evidence` | `mcu_knowledge.evidence`、`mcu_reference` | 有来源时可用 |

V1 不新建六个 MCP 工具。先映射、先暴露缺口。

### 9.3 返回信封

```json
{
  "result": "ok|partial|unknown|conflict",
  "facts": [],
  "sources": [],
  "assumptions": [],
  "unknowns": [],
  "warnings": []
}
```

### 9.4 事实与未知项

```json
{
  "id": "F7",
  "subject": "PA5",
  "kind": "pin_function",
  "value": "I2C1_SCL",
  "confidence": "source_checked",
  "source": "mcu_knowledge",
  "evidence_ref": "…"
}
```

```json
{
  "id": "U1",
  "topic": "OLED 模块 VCC",
  "why": "第三方模块资料缺失",
  "owner": "user",
  "blocking": true
}
```

规则：

- 引脚功能、电压、电流、时钟等关键事实必须 `source_checked` 或用户确认。
- `unknown` 阻断对应 readiness，或要求非安全风险的显式接受。
- 安全关键未知项不能 waiver。
- MCU 知识不能证明第三方模块的电压、上拉或引脚排列。
- 不能根据相邻系列 MCU 自动补齐未知事实。

## 10. 六阶段详细职责

### 10.1 需求设计

输入：产品想法、使用场景、供电、交互、预算、边界。

输出：`project.brief`、`project.out_of_scope`、`requirements[]`、`constraints[]`、`unknowns[]`、`knowledge_facts[]`。

readiness：至少一条 Must；每条 Must 有可观察验收合同；`required_evidence` 明确；预算和约束中的未知项显式；用户确认范围。

不在本阶段分配引脚、写代码、选具体模块。

### 10.2 硬件选型

输入：需求、约束、已有硬件、知识事实。

输出：`targets[]`、`firmware_projects[]`、`hardware.modules[]`、电源轨草案、决策记录与替代方案、未知项。

readiness：精确 board/mcu；固件工程路径与 target 关联；模块 model/interface/supply；关键事实有来源或标 unknown；不分配引脚。

### 10.3 系统设计与功能拆解

输入：需求、硬件基线、知识事实。

输出：`architecture.modules[]`、`architecture.interfaces[]`、`architecture.resources`、`verification.cases[]`、模块依赖图。

readiness：功能边界清晰的模块集合；模块有 target/fw/interface/acceptance；每条 Must 被模块或验证用例覆盖；多固件有接口合同；资源预算明确；不写代码、不分配最终引脚。

允许纯软件模块，不强制“一个硬件一个模块”。

### 10.4 电路搭建

按模块推进，不是全局阶段。

每个模块：

1. 选择接线 revision；
2. 分配引脚和电源；
3. 检查电平、电流、上拉、保护；
4. 记录安全检查；
5. 用户确认物理接线；
6. 记录 confirmation。

readiness：该模块当前接线 revision 已确认；电气检查无 fail；无 open safety blocker；引脚无冲突。

改一个模块的引脚，生成新 revision，只失效该模块相关证据。

### 10.5 单模块编程

每个模块独立推进：

```text
Wiring → Implementation → Build → Flash → Verification
```

维度独立：

- 纯软件模块可以没有 Wiring。
- 已接线模块可以还没开始 Implementation。
- Build 失败不阻止其他模块继续。
- Verification 失败只让该模块 blocked。

规则：一次只改一个模块或一个变量；Build、Flash、Verification 分别记录证据；用户确认接线不等于 hardware pass；模块 verified 必须有满足验收合同的当前证据。

### 10.6 功能联调

输入：已验证模块、接口合同、Must 需求。

输出：主控逻辑/状态机、集成场景、回归记录、故障和边界、未决问题、演示步骤。

readiness：每条 Must 按自己的 `required_evidence` 有当前证据；system 需求有 system 场景；无 open safety blocker；回归通过。

## 11. Skill 结构与 Review 2 交付

V1 只新增一个 Skill 目录：

```text
apps/agent-host/resources/embeddedskills/embedded-product-workflow/
├─ SKILL.md
├─ references/
│  ├─ lifecycle.md
│  ├─ project-loop.md
│  ├─ requirements.md
│  ├─ hardware.md
│  ├─ verification.md
│  ├─ manifest.md
│  ├─ routing.md
│  ├─ example-py32.md
│  └─ THIRD_PARTY_NOTICES.md
├─ assets/
│  └─ manifest.template.json
└─ scripts/
   └─ product_state.py        # Review 3 才实现
```

不新增独立的 `mcu-project-loop`、`wiring-safety-check`、`hardware-tdd`、`board-selection` Skill，全部以 Reference 形式复用。

Review 2 只写：

1. `SKILL.md`；
2. `references/lifecycle.md`；
3. `references/manifest.md`（状态模型设计）；
4. `references/THIRD_PARTY_NOTICES.md`；
5. `assets/manifest.template.json`。

其余 Reference 可以在 Review 2 后半段补齐，但 Python 校验器放到 Review 3。

### 11.1 SKILL.md 内容

- 何时使用、何时不用；
- 分层与边界；
- 六阶段和模块任务板；
- 启动/恢复流程；
- 任务唯一来源；
- 证据类型与版本；
- 安全阻断；
- 知识事实/未知项；
- 写入机制；
- 路由表；
- 命令速查（仅设计，不实现）；
- 硬规则；
- Reference 索引。

触发条件：

```text
从零做完整产品 / 多模块 / 跨会话恢复 / 需求变更 / 需要从需求到样机
```

不触发：

```text
单驱动 / 单编译 / 单烧录 / 单调试 / 芯片知识查询
```

已有 manifest 的项目：

```text
先 status 恢复，不重新走需求分析。
```

## 12. V1 范围

### 12.1 做

- 一个产品研发 Skill；
- 一个 manifest；
- 一个 events.jsonl；
- 一个轻量校验器（Review 3）；
- 复用 Reference；
- PY32F072-STK 垂直切片。

### 12.2 不做

- KiCad/PCB/BOM/DFM/认证/外壳/产测；
- 自动化 HIL 测试台；
- 多固件完整联调；
- 新 build/flash/serial/driver 能力；
- 新 MCP 工具；
- 多 Agent 编排；
- 六份阶段 Markdown；
- 修改 `docs/product.md`；
- 把新 Skill 放到 catalog 首位；
- 复制 ADtoKeil 代码或文本。

## 13. 验证计划

### 13.1 Review 2

- Reference 链接可解析；
- SKILL.md frontmatter 正确；
- 状态模型能表达：模块不同维度不同状态、两个模块同时处于不同进度、引脚变化只影响相关证据、用户确认不等于 hardware pass、安全阻断不可 waiver。

### 13.2 Review 3

Python 校验器单元测试：

1. `init` 创建 manifest、目录、事件日志。
2. `apply --dry-run` 不写；敏感变更需要用户批准。
3. `apply --yes` 原子写入、revision 增加、事件追加。
4. 任务维度正交：wiring done、implementation in_progress、verification not_started。
5. 证据阶梯：build → flash → hardware；缺前置证据拒绝。
6. 证据失效：FW1 变化不影响 FW2；wiring revision 变化只影响相关模块。
7. 安全阻断：level fail 必须 open safety blocker；safety 不能 waived。
8. Confirmation：wiring pass 只写 confirmed，不生成 hardware 证据。
9. required_evidence：hardware-only 需求不强制 system。
10. 重复 ID、无效引用、依赖环、删除被引用实体都被拒绝。
11. `events.jsonl` 追加审计。
12. 并发、锁、revision mismatch。

### 13.3 Review 4

知识能力映射：哪些现有工具能给出 `source_checked`，哪些只能 `partial`，哪些必须 `unknown`。不新建 MCP 工具。

### 13.4 Review 5

PY32 垂直切片：

1. 需求转验收合同；
2. 查询 PY32 事实；
3. 选型和未知项；
4. 模块拆解；
5. 接线 revision 和用户确认；
6. OLED 模块 build/flash/hardware 验证；
7. 改引脚只失效 OLED 相关证据；
8. 超温报警 system 场景；
9. 全程复用 `keil`、`workflow`、`pyocd`、`serial`。

真实烧录和串口验证只在用户明确授权后进行。

## 14. 实施顺序

| 阶段 | 内容 | 是否写代码 |
|---|---|---|
| Review 1 | 架构、状态模型、复用边界 | 否 |
| Review 2 | SKILL.md、lifecycle、manifest、notices、template | 只写文档 |
| Review 3 | `product_state.py` 和单元测试 | 是 |
| Review 4 | 知识和能力路由接入 | 是 |
| Review 5 | PY32 垂直切片 | 是，需硬件授权 |
| Review 6 | 仓库接入：README、catalog、inventory、provenance、docs | 是 |

## 15. 风险与对策

| 风险 | 对策 |
|---|---|
| 模型绕过 `apply` 手改 manifest | 规则、`validate`、events；不能完全技术阻止，评审看 diff |
| 证据失效过度或不足 | 按 target/module/wiring/fw/build/artifact/config/sdk 精确绑定，不做 Git commit 全局失效 |
| 模块状态再次退化成单链 | 五维任务独立，模块汇总由脚本计算 |
| 用户确认被当成硬件验证 | `confirmations` 与 `evidence` 分离，hardware 必须有 observation 和 case |
| 安全阻断被 waiver | validator 拒绝 safety waiver；level/power/current fail 必须有 safety blocker |
| 知识层能力被高估 | 逻辑能力映射现有工具；没有就 unknown，不新造 MCP |
| MIT 改编缺声明 | `THIRD_PARTY_NOTICES.md` 记录 commit、文件、许可证、修改，保留 MIT 文本 |
| ADtoKeil 许可不一致 | 只借架构，不复制；标记 `license_discrepancy` |
| 多固件范围膨胀 | V1 只单固件验证，Schema 保留 |
| Skill 过度触发 | 窄描述；不放 catalog 首位；测试单模块、编译、烧录不触发 |

## 16. Review 2 审核清单

1. 模块任务五维正交：Wiring、Implementation、Build、Flash、Verification 独立，模块汇总由任务和证据计算。
2. 接线按模块版本化：`wiring.revisions[]` 支持 `scope: module|board`，`confirmed` 只对当前 revision 有效。
3. 证据按作用域失效：target/module/wiring/fw/build/artifact/config/sdk 精确绑定，不做全局 stale。
4. Manifest 唯一写入机制：`apply`、diff、用户确认、原子写入、events；`record` 只追加证据、确认、决策。
5. 门禁只计算不声明：没有 `gate open`、`advance`、`reopen`；`status/validate` 计算 readiness。
6. 安全不可 waiver：safety blocker 只能 resolved；level/power/current fail 强制阻断。
7. 知识层只映射不新造：六个逻辑能力先映射现有工具，缺失明确 unknown。
8. Review 2 只写文档：SKILL.md、lifecycle、manifest、notices、template；校验器放到 Review 3。
