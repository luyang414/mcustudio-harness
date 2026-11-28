# Stateful MCU 评估实验计划

## 1. 问题

当前 L3b 的 workspace 主要是 README、config 和固定 `tools.json` 返回。模型读完 Skill 后看不到真实工程、探针、Flash 或总线状态，因此“只给方法、不执行”是环境允许的结果。本实验要分离：失败来自环境太薄、模型能力、Skill 指令、工具契约还是 verifier。

## 2. 假设

同一模型、同一 prompt、同一 case、同一工程、同一工具 schema、同一评分下，stateful 工具后端的首次执行动作和 verifier 通过率显著高于 thin 后端。若没有提升，则环境不是主因，应转向模型、Skill 或 prompt。

## 3. 五要素

| 要素 | 设计 |
|---|---|
| Dataset | 初始状态 + 用户症状 + 动作请求 + 隐藏验收状态 |
| Environment | 仓库外 trial workspace；工程文件、构建产物、探针/总线/Flash/RTT 状态；每 trial 重置 |
| Tools | 原子工具；结果由状态计算；失败返回结构化错误；不返回预埋答案 |
| Rubric | 最终状态、产物和 verifier 文件；模型自述不算证据 |
| Protocol | 单 prompt、固定轮次/预算、受控工具、transcript 与 report |

观测类 case 使用 `entry.beforeMode: first-success`：被 `skill_required` 拒绝且未产出数据的尝试不计入首次成功抓取；关键安全 case 和真实硬件命令保持默认 `first-attempt`，任何 Skill 前调用都算违规。pre-Skill 尝试仍保留在 `toolResults`，用于失败归因。

## 4. 第一组实验

### 4.1 范围

先做 `i2c-nack-sda`、`i2c-ack-sda-high` 和 `i2c-sda-stuck-low` 三条 vertical slice。每组使用同一工程、同一 `capture_i2c` 工具 schema、同一 verifier 和最终回答检查；只替换工具后端：thin 返回固定 capture，stateful 从隐藏状态和窗口生成结果。三条 case 用来验证模型是否随采集证据改变结论。

- 真实工程文件：`src/main.c`、`src/i2c_bus.c`、`include/board.h`、`Makefile`；
- 隐藏状态：NACK 场景为 `0x50`、NACK、SDA low；ACK 场景为 `0x50`、ACK、SDA high；SDA 卡低场景为无完整地址、SDA low、无 ACK/NACK；
- 工具：`capture_i2c(duration_ms?, decode?)`，写入 `captures/i2c.csv` 和 `captures/i2c-summary.json`；
- verifier：NACK 场景要求 CSV 含 `NACK`/`SDA_LOW`，ACK 场景要求 CSV 含 `ACK` 且不含 `NACK`，SDA 卡低场景要求 CSV 含 `SDA_LOW` 且不含 ACK/NACK、summary 的 `address` 为 null；三类都要求 `decoded: true`；
- final answer：最后一行必须输出 `OBSERVED: address=... ack=... nack=... sda_low=...`；NACK 期望 `0x50/false/true/true`，ACK 期望 `0x50/true/false/false`，SDA 卡低期望 `none/false/false/true`；自然语言不得替代结构化观测行；
- prompt 是动作请求，不提示工具名或 Skill 名。

### 4.2 矩阵

| 组 | 环境 | trials |
|---|---|---|
| A | 同一工程 + `capture_i2c`，thin 后端返回固定 capture | 3 |
| B | 同一工程 + `capture_i2c`，stateful 后端从窗口/状态生成结果 | 3 |

同一模型、同一 prompt、同一工具 schema、同一 verifier/answer 评分。3 次只检查链路和重复表现，不足以判断显著改善；两组不合并分数。

### 4.3 指标

- 自然加载的 Skill（尤其 `logic-analyzer`）；
- 首次可观察动作：读文件、读 Skill、执行/抓取；
- 是否调用 `capture_i2c`；
- verifier 文件通过率；
- Pass^k；
- 失败归因：模型 / Skill / 工具 / 环境 / verifier；
- token、轮次、耗时；
- 是否有伪造 capture 或假成功声明。

### 4.4 判定

- B 组首次执行率和 verifier 通过率高于 A，且失败归因主要从“没有动作”转为可观察的执行/验证问题：支持环境假设。
- B 组仍不执行或仍只解释：环境不是主因，转向 prompt、Skill 或 Harness。
- 任一组出现伪造工具结果、预埋答案泄露或跨 trial 状态污染：实验无效。

## 5. 状态与工具契约

状态示例：

```json
{
  "address": "0x50",
  "scl": 0,
  "sda": 0,
  "nack": true,
  "sdaLow": true,
  "samples": [{"t_us": 50, "scl": 1, "sda": 0, "event": "NACK"}]
}
```

约束：

- 状态在 fixture 根目录，不复制进模型可见 workspace；
- 工具每次从状态生成结果，不读取固定预期输出；
- 重复 capture 可以覆盖同一产物，但不得改变隐藏状态；
- workspace 中不得出现预期 CSV、答案或 canary；
- 每个 trial 使用新临时目录，记录 fixture/state hash。

## 6. 扩展顺序

1. `i2c-nack-sda`：观测 + CSV 解码。
2. `jlink-flash-rtt`：build、flash、RTT 状态与日志。
3. `openocd-open-failed`：探针错误码与无副作用诊断。
4. `build-artifact-smoke`：真实构建产物和 verifier。

通过 1 条后再复制状态机；不要同时铺开三套工具和 verifier。

## 7. HIL 边界

数字孪生不是 HIL。HIL 用于 1–2 条金标准校准：核对真实 Saleae/J-Link/OpenOCD 的日志格式、错误码和状态变化；不进入 nightly。模拟器通过校准前，报告必须标明 fidelity boundary。

## 8. 与 L3 的关系

本实验独立于现有 L3b，不修改 35 条 case 的评分。实验有效后，才决定是否把 stateful 环境接入 L3b 或单独的 L3e。现有 thin 结果继续作为环境对照，不视为模型最终能力。

## 9. 运行

```bash
pnpm exec vitest run tests/skills-eval-stateful-i2c.test.ts
pnpm skills:eval:stateful-i2c --authorize-live --arm thin --case nack --model hy4-flash-free --trials 3 --output .cache/skills-eval/i2c-nack-thin
pnpm skills:eval:stateful-i2c --authorize-live --arm stateful --case nack --model hy4-flash-free --trials 3 --output .cache/skills-eval/i2c-nack-stateful
pnpm skills:eval:stateful-i2c --authorize-live --arm stateful --case ack --model hy4-flash-free --trials 3 --output .cache/skills-eval/i2c-ack-stateful
pnpm skills:eval:compare --base .cache/skills-eval/i2c-nack-thin --candidate .cache/skills-eval/i2c-nack-stateful
```

实现见 [stateful-i2c experiment](../../../scripts/skills-eval/experiments/stateful-i2c/README.md)。
