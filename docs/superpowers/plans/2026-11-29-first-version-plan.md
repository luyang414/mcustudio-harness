# 首版：DSH React 只读硬件视图与测试环境接口验证计划

> 版本选择约定已更新。当前实现以[工程锁与轮次版本](../../subsystems/knowledge-skills.md#工程锁与轮次版本)为准。工程在下一轮派发时重新读取绑定，同一会话可在下一轮采用新版本，历史快照只用于取证。

- 状态：T0–T3 已完成；T4 修复完成，待复核
- 日期：2026-11-29
- 版本：v0.6
- 范围：DSH React 三视图、知识包读取与反向验证、测试环境接口、账号与用户数据边界、USART1 证据链
- 不在本次：通用 `knowledge_view` 契约、完整工程占用识别、旧版交互配置器、完整代码生成、商业化许可/套餐/支付/设备管理、第二系列适配

## 0. 审核结论与首版退出条件

首版退出只看两条：

1. **本地已安装知识包在未登录、未发消息、未授权执行时，能打开引脚/外设/时钟三视图。**
2. **一个固定 Keil 工程的 USART1 改动能从会话追到实际 Diff、独立构建结果和图上证据。**

账号联调、官方 AI 额度、授权内容分发是独立验收，不作为三视图和 USART1 链路的前置。测试环境账号接口按已确认的 HTTP 地址联调，不引入 TLS 前置条件。

## 1. 目标与范围

一句话：**在 DSH React 里，用本地知识包打开已有 PY32F072E 工程即可看到 LQFP64 引脚、统一结构的外设列表和精简时钟路径；让 Agent 调整 USART1 后，能在同一套视图里核对“芯片支持 → 源码已识别 → 本轮建议 → 已写入”，并把构建结果独立展示。**

| 做 | 不做 |
|---|---|
| DSH React 独立「硬件」页签 | 旧 Vue 只读壳、右侧边栏承载主视图 |
| 引脚：LQFP64 封装图、64 脚、单脚详情、搜索 | 拖拽分配、编辑 AF |
| 外设：一套 schema 渲染器覆盖 USART/SPI/I2C/TIM/ADC | 按 IP 写组件、USART 专用分支 |
| 时钟：consumerPaths 拓扑、上下游、公式、外设时钟 | X6 画布、MUX/分频编辑 |
| 纯读取知识包 + 反向验证 | 执行 `query.cjs` 才能看图 |
| USART1 四态 + 独立构建结果 | 全工程外设占用/冲突扫描 |
| 账号与用户数据边界 | 许可、套餐、支付、设备管理、SSO |

## 2. 数据与旧代码复用

### 2.1 知识包基线

| 项 | 值 |
|---|---|
| 知识包 | `kb-mcu-puya-py32f072e` 0.1.0 |
| 料号/封装 | `PY32F072R1BT7-E` / LQFP64，`pins.json` 64 脚 |
| 引脚 | `PA9` #42 `USART1_TX` AF1；`PA10` #43 `USART1_RX` AF1 |
| 电源/地 | `VSSA` #12、`VCCA` #13、`Vss` #31/#63、`Vcc` #32/#64，无 GPIO `port`/functions，属正常脚位 |
| 外设 | `ips.json` 实例；`data/ips/<IP>/parameters.json` 统一模块结构；实例可 `removedParameters` / `parameterOverrides` |
| 时钟 | `clock.json` 的 `consumerPaths`、`fields`、`formulas`；`SYSCLK` 是 mux，无单一 `parent` |
| 分发 | `manifest.json`：`distribution: local_only` |

### 2.2 旧代码复用

| 旧资产 | 移植到 DSH React 的部分 | 不复用 |
|---|---|---|
| `Chip/QFP.vue`、`Chip/BGA.vue` | 四边/阵列布局、脚号排列、中心丝印、缩放适配 | Vue 模板 |
| `Chip/tools.ts` | 方向分组、脚号补零、搜索、着色 | 编辑、锁定、自动分配 |
| `DragZoom.vue` | 滚轮缩放、拖拽、自动填充、复位 | 编辑交互 |
| `Config/Items/*` | `moduleOrder`/`modules`/`parameters` 的 type 映射 | 表单编辑、`tree.cjs` |
| `clockData.ts` | 节点类型、公式语义 | X6、节点拖动 |
| `UserLogin`/`UserRegister`/`UserInfo` | 字段、校验、接口顺序 | Vue 页面 |

不运行旧 Vue 前端；上述只作为算法和字段映射来源。

## 3. 账号联调（独立里程碑）

### 3.1 接口边界

测试环境使用旧项目 `D:\WorkSpace\mcu\mcustudio-v2m\env\.env` 的 `VITE_BASE_API='http://mcu-studio-test.mudlife.cn/stage-api'`。桌面端用 `MCU_ACCOUNT_API_BASE` 注入，不写死。

按旧后端源码，实际接口为：

| 用途 | 接口 |
|---|---|
| 登录 | `POST /login` |
| 注册 | `POST /login/register` |
| 发送邮箱验证码 | `POST /login/sendCode/mail` |
| 校验邮箱验证码 | `POST /login/validEmailCode` |
| 找回密码 | `POST /login/forgetPwd` |
| 修改密码 | `PUT /system/user/profile/updatePwd` |
| 用户信息 | `GET /getInfo` |
| 退出 | `POST /logout` |

客户端必须同时处理 HTTP 状态和响应体业务码：旧服务会在 HTTP 200 下返回 `code: 401`，不能只看 HTTP status。

### 3.2 用户数据边界

桌面端只采集和展示核心字段：`userName`、`nickName`（可选）、`email`、`status`、`avatar`、`createTime`、`loginDate`；`password` 只作为登录、注册、改密表单的瞬时输入，不存储、不展示、不写日志。注册只提交 `userName`、`email`、`password`、`confirmPassword`、`uuid`、`code`。

- 旧 `LoginService.register` 在没有画像字段时不写 `sys_user_profile`，但服务端仍会设置 `user_type`、`login_ip` 并分配默认角色；这是服务端行为，不改变桌面采集边界。
- `sys_user_profile` 历史数据保留，不在首版 UI 展示。
- 旧用户 BCrypt 密码继续可登录；生产环境清理 `admin`/`ry` 演示账号。
- `token` 存 Electron Main 的 `safeStorage`，不暴露给 renderer；HTTP 200 + `code:401` 与 HTTP 401 都清 token。

### 3.3 不阻塞本地视图

账号联调放在独立里程碑 T5；T0–T4 不依赖登录、验证码或账号服务。本地打开工程、读包、三视图和 USART1 链路在未登录时可用。

## 4. 知识包读取与反向验证

### 4.1 读取与版本规则

由 Host 按**会话身份 + 工程身份**解析用户库，renderer 只接收 DTO，不接收包根路径或原始文件句柄。

读包身份复用 `KnowledgeSkillStore.verify(entry)`：预期摘要来自 registry 的 `contentFingerprint` + `manifestSha256`；只从受管版本目录读取 `manifest.json` 声明且校验通过的文件；额外、缺失或改动都按 `skill_tampered` 拒绝。**首版不设 DTO 缓存**：每次读取都先 `KnowledgeSkillStore.verify(entry)` 复核目录和清单，再校验实际解析文件的缓冲区；只改 `pins.json`、保留 manifest 和 registry 不变时，同会话重读也必须返回 `skill_tampered`，不能返回旧图或旧体检结果。

| 场景 | 使用哪个版本 |
|---|---|
| 已有会话快照（显式新建、已领取或已提交） | 会话快照 |
| 仅 Host 启动预建且尚未领取的空白会话 | 当前工程锁（`mcustudio.json` 的 `knowledgeSkills`）做预览 |
| 上述预建空白会话提交首条消息后 | 创建时固定的会话快照 |
| 恢复的旧会话缺快照 | 显示“未绑定知识包”，不回退当前工程锁 |

切换会话/工程时取消在途读取并丢弃迟到结果。读取流程：Host 打开受管包目录 → 按 registry 身份核对 `manifest.json` → 只读清单声明文件 → 读入缓冲区校验 SHA-256 → 用同一缓冲区解析 → 生成 DTO 和 `KnowledgePackHealth`；不允许“先校验路径、再重新打开文件解析”。

### 4.2 首版 DTO

```ts
interface PinViewData {
  pack: { skillId: string; version: string; fingerprint: string; distribution: string }
  device: { part: string; package: string }
  pins: Array<{
    number: number
    pad: string
    port?: string
    kind: 'gpio' | 'power' | 'ground' | 'nc' | 'reserved'
    functions: Array<{ signal: string; value: string; af?: number; shareGroup?: string }>
  }>
}

interface PeripheralViewData {
  pack: { skillId: string; version: string; fingerprint: string }
  instances: Array<{
    name: string
    ipType: string
    profile: string
    rccSource: string
    modules: Array<{
      key: string
      label: string
      parameters: Array<{
        key: string
        label: string
        type: 'enum' | 'integer' | 'boolean' | 'string' | 'table' | 'list'
        defaultValue: unknown
        overrideValue?: unknown
        effectiveValue: unknown
        valueSource: 'template' | 'override' | 'project' | 'unknown'
        removed: boolean
        unit?: string
        options?: Array<{ value: string; label: string }>
      }>
    }>
  }>
}

interface ClockViewData {
  pack: { skillId: string; version: string; fingerprint: string }
  nodes: Array<{ id: string; kind: string }>
  formulas: Record<string, string>
  selected: {
    instance: string
    consumerPath: string[]
    activePath: string[] | null
    values: Record<string, number | null>
  }
}

interface KnowledgePackHealth {
  status: 'ok' | 'warning' | 'error'
  checks: Array<{ id: string; status: 'pass' | 'warn' | 'fail'; detail: string }>
  counts: { pins: number; gpioPins: number; instances: number; clockConsumers: number }
  gaps: string[]
}
```

### 4.3 反向验证规则

| 检查 | 规则 |
|---|---|
| 完整性 | `manifest.json` 文件存在、SHA-256 匹配；读取和解析使用同一份已校验字节 |
| 封装 | `pins.package` 与工程封装一致；LQFP64 按包定义应为 64 脚，脚号 1–64 连续、不重号 |
| 引脚 | GPIO 脚必须有 `port` 和 functions；电源/地/NC/reserved 允许无 `port`、无 functions，显示为对应 kind |
| 外设实例 | 必须解析 `parameters.json` + `parameterOverrides` + `removedParameters`；`I2C1` 删除 `DataHoldTimeSel`/`OwnAddress2Masks`，`TIM3` 覆盖 `CounterPeriod`，`USART3/4` 覆盖 `Mode` |
| 路由 | 按封装裁剪无 AF 的路由；裁剪结果必须与实例定义一致，不能把被裁掉的路由当成可用 |
| 时钟 | `consumerPaths` 的每个目标都有定义，节点都存在；`SYSCLK` 作为 mux 允许无 `parent`；不得把候选 option 当活动路径 |
| 关键事实 | `PA9` #42 `USART1_TX`、`PA10` #43 `USART1_RX`、`USART1.rcc.source=PCLK` 只作为样本断言，不作为通用运行时规则 |

`KnowledgePackHealth` 在视图顶部显示“数据体检”；`error` 阻止渲染并显示原因，`warning` 正常渲染但把缺口标到对应引脚/实例/时钟节点。另提供 `pnpm knowledge:view:verify -- --pack <dir> --part <part>`。

语义损坏用例必须使用**清单与哈希自洽**的测试包（删脚、重号、缺 profile、断 consumerPath 等），否则会先在完整性检查处失败，无法证明体检规则有效。完整包关闭执行授权并断言无子进程，作为“纯读取”的验证；删除 `query.cjs` 属于完整性错误，不是纯读取用例。

## 5. 三视图

### 5.1 入口与作用域

- 入口：会话顶部视图页签「对话 | 工程 | 硬件」中的「硬件」；只在 `mcu` 预设显示。
- 不放在右侧边栏：右侧边栏只做文件预览、Diff、详情/证据；主视图保持完整三视图。
- 随会话：用当前会话的工程根和知识包版本；切换会话/工程时重新读取并丢弃迟到结果。
- 空白会话也显示；工程未就绪显示空状态和绑定入口。
- 工程页与会话版本不一致时，顶部标「会话包版本 / 工程包版本」，按会话版本渲染。

### 5.2 引脚视图

- 复用旧 QFP 分边算法，LQFP64 四边封装图、脚号 1–64、中心料号/封装。
- `kind` 决定显示：GPIO 显示端口和复用；电源/地显示 `VSSA`/`VCC` 等，不要求 functions。
- 默认高亮 `PA9` #42 `USART1_TX`、`PA10` #43 `USART1_RX`。
- 搜索、按功能过滤、点击详情、缩放拖拽；无编辑入口。

### 5.3 外设视图（统一结构）

一个 React 组件渲染所有 `ipType`。读取端先解析实例定义，React 只消费已解析的模块/参数：

- 基础参数来自 `parameters.json`；实例 `parameterOverrides` 覆盖默认值；`removedParameters` 删除字段。
- 参数显示 `effectiveValue`，并标注来源：模板初值 / 实例覆盖 / 工程值 / 未知。
- 左列表按 `ipType` 分组；右详情按 `moduleOrder` 显示 `MODE`/`Parameter`/`GPIO`/`NVIC`/`DMA`。
- 不写 `if (ipType === 'USART')`；USART1 只是首个完整样例。
- 首版验收至少覆盖 `USART1`、`SPI1`、`I2C1`、`TIM2`、`TIM3`、`ADC1`；断言 `I2C1` 不出现删除字段、`TIM3.CounterPeriod` 为 65535、`USART3.Mode` 只有覆盖后的选项。

### 5.4 时钟视图（精简）

用 `clock.json` 的 `consumerPaths` 展示已知拓扑，不用 `parent` 逐级上溯：

- 例：`USART1: SYSCLK → HCLK → PCLK → USART1`；`TIM2: SYSCLK → HCLK → PCLK → TIM_PCLK → TIM2`；`ADC1` 对应 `... → PCLK → ADC`。
- 实例到 `consumerPaths` 的解析复用查询规则：先按实例名，找不到再去掉数字后缀；`ADC1 → ADC`、`USART1 → USART1`、`TIM2 → TIM2`。
- 始终显示完整 consumerPath。`activePath` 只在工程证据确定完整上游时钟源和分频时高亮；上游未知时保持 unknown。
- `values` 按节点所需输入独立计算：已知 `PCLK` 和该外设分频值即可显示下游推导频率，不要求知道 PLL/SYSCLK 来源。
- `SYSCLK` 是 mux，候选输入在 `fields['RCC_CFGR.SW'].values`，不得把某个候选当成当前活动路径。
- 计算：`TIM_PCLK = PPRE == 1 ? PCLK : PCLK × 2`；`ADC_CLK = PCLK / ADCDIV`（2/4/6/8）。数值验收：PCLK=8 MHz 时 TIM2 `PPRE=2 → 16 MHz`，ADC1 `ADC_DIV=4 → 2 MHz`；只知 PCLK 时可显示下游可推导频率，但上游活动路径标 unknown。
- 样式用简单纵向路径/轻量 SVG；不做 X6、节点拖动、MUX 编辑。

## 6. USART1 证据链

### 6.1 四态与构建分开

| 状态 | 含义 | 证据 | 无证据时 |
|---|---|---|---|
| `chip_supported` | 包声明 USART1、PA9/PA10 路由 | `pins.json`、`ips.json` | 包未覆盖 |
| `source_detected` | 工程源码识别到 USART1 初始化/引脚配置 | `path:line` | 尚未识别占用 |
| `proposed` | 本轮 Agent 修改建议 | 只读 proposal（见 6.2） | 方案见会话 |
| `written` | 实际文件 Diff 已写入 | Diff/文件快照 | 尚未写入 |

`build` 独立显示：`not_run` / `running` / `passed` / `failed`。文件已写入但构建失败时同时显示“已写入”和“构建失败”，不能把 `written` 当成构建成功。

### 6.2 Proposal 契约

`proposed` 是绑定 `projectRoot`、`sessionId`、`turnId`、`createdAt` 的只读会话记录，不承担写入：

```json
{
  "instance": "USART1",
  "pins": { "before": ["PA9", "PA10"], "after": ["PA9", "PA10"] },
  "clock": { "before": "PCLK", "after": "PCLK" },
  "reason": "..."
}
```

实际写入仍走现有文件编辑权限和真实 Diff；`mcu_peripheral_edit` 不参与首版。切换会话、取消轮次或轮次失效时，proposal 不展示、不串到下轮。

### 6.3 T4 验收样本与构建归属

固定样本改用 E 系列 SDK 的隔离副本：`PY32F072E_Firmware_V1.1.2/Projects/PY32F072E-STK/Example/USART/USART_HyperTerminal_IT`。在副本中准备可构建基线：USART1、PA9/PA10、115200；`mcustudio.json` 显式登记 `PY32F072R1BT7-E / LQFP64`；保留工程引用的 `Drivers` 相对布局；Keil target `Project`，device `PY32F072xB`。原 STK 样例实际初始化 USART2/PA2/PA3，不能直接用作 USART1 验收样本。复制到隔离工作区后先构建通过，记录源文件哈希、`.uvprojx` target、编译器/命令和输出产物哈希。验收动作只改 `115200 → 9600`；会话建议、Diff 和图上都要能看到这个值。

验收覆盖：

- 正常路径：识别 → 建议 → 写入 → 独立构建通过 → 图上四态和构建结果。
- 构建归属：构建回执绑定写入后的源码版本（source manifest hash + target + command + artifact hash）；同一会话较早的成功构建在新 Diff 后失效，不能挂到新写入上。
- 拒绝/取消：拒绝或取消发生在写入前时零写入；已经写入后取消则保留实际 Diff。
- 写入后构建失败：显示 `written` + `build failed`，不显示“已完成”。
- 源码识别不到：显示“尚未识别占用”，不猜。
- `knowledge_query`：T4 默认不依赖它；若调用，必须先在 `apps/agent-host/resources/knowledge-reviews.json` 为样本包指纹和 query hash 增加受信审阅记录。当前默认 reviews 为空，用户授权本身不足以启动查询。

## 7. 实施顺序

| 里程碑 | 内容 | 退出标准 | 依赖 |
|---|---|---|---|
| T0 包读取与体检 | `knowledge-view-reader`、`KnowledgePackHealth`、损坏包样本 | 本地包体检通过；语义损坏可检出；无 `query.cjs` 执行 | 知识包 |
| T1 DSH 引脚 | QFP 分边、搜索、缩放、电源/地处理 | LQFP64 64 脚；PA9/42、PA10/43；VSSA/VCC 正常 | T0 |
| T2 DSH 通用外设 | 已解析实例定义 + 一套 schema 渲染器 | 5 类实例同一组件；I2C1/TIM3 覆盖断言通过 | T0 |
| T3 DSH 时钟 | `consumerPaths`、上下游、公式、输入计算 | USART1/TIM2/ADC1 有输入与缺输入用例通过 | T0 |
| T4 USART1 证据链 | 识别、proposal、Diff、独立构建、负向路径 | E 系列 USART1 隔离样本四态 + 构建失败用例 | T1–T3 |
| T5 账号联调 | 测试 HTTP 接口、业务码 401、最小注册、改密 | 账号独立验收通过；不影响 T0–T4 | 旧后端 |
| T6 第二系列 | 接第二个系列，记录字段差异，再定 `knowledge_view` | 第二系列三视图可用；差异清单完成 | T1–T5 |

T0–T4 是首版核心；T5 独立，不能用账号或登录阻塞本地视图。T6 不属于首版验收。

## 8. 验收清单

### 8.1 本地三视图

- [ ] 未登录、未发消息、未授权执行，本地已安装包可打开「硬件」页签和三视图。
- [ ] 显式新建会话用创建时快照；仅 Host 预建未领取空白会话用工程锁预览；首条消息后使用会话快照；旧会话缺快照显示未绑定。
- [ ] 切会话时旧请求的迟到结果被丢弃，不串数据；右侧边栏只承载详情/证据。
- [ ] 首次成功读取后只修改已安装的 `pins.json`（manifest/registry 不变），同会话重读必须返回 `skill_tampered`；首版无 DTO 缓存，不显示旧数据或旧体检通过。
- [ ] 引脚：64 脚；PA9 #42/USART1_TX、PA10 #43/USART1_RX；VSSA/VCCA/Vss/Vcc 正常显示为电源/地。
- [ ] 外设：USART1/SPI1/I2C1/TIM2/TIM3/ADC1 同一组件；I2C1 删除字段不出现；TIM3.CounterPeriod=65535；USART3.Mode 使用覆盖选项。
- [ ] 时钟：USART1/TIM2/ADC1 的 consumerPath 正确（`ADC1 → ADC`）；PCLK=8 MHz 时 TIM2 `PPRE=2 → 16 MHz`、ADC1 `ADC_DIV=4 → 2 MHz`；上游未知但 PCLK+分频已知时仍显示推导频率、`activePath=unknown`；缺输入为 unknown；不把候选 mux 当活动路径。
- [ ] 纯读取：完整包 + 关闭执行授权时三视图可用且无子进程；删除 `query.cjs` 报完整性错误。
- [ ] 语义损坏包（清单/哈希自洽）能检出缺脚、重号、缺 profile、断 consumerPath。
- [ ] USART1：E 系列 USART1/PA9/PA10/115200 隔离样本；改 9600 后会话建议、Diff 和图上值一致；正常四态；拒绝/取消发生在写入前时零写入，写入后取消保留 Diff；写入后构建失败同时显示 `written` + `build failed`；旧构建在新 Diff 后失效。

### 8.2 账号（独立）

- [ ] `MCU_ACCOUNT_API_BASE` 指向测试 HTTP 地址；`POST /login` 旧测试账号可登录。
- [ ] `POST /login/sendCode/mail` 发码、`POST /login/forgetPwd` 找回密码、`POST /logout` 退出可用。
- [ ] `POST /login/register` 最小注册成功，`sys_user_profile` 不新增；`PUT /system/user/profile/updatePwd` 可改密。
- [ ] HTTP 200 + 业务 `code:401` 与 HTTP 401 均清 token 回登录。
- [ ] `password` 只作为表单瞬时输入，不存日志、不展示；token 不出现在 renderer、日志或导出中。

## 9. 风险与待确认

| 风险/未决 | 处理 |
|---|---|
| 旧 Vue 算法移植到 React 后行为偏差 | 只移植算法；用同一包数据对照测试 |
| `pins.json` 无 `dir` | 按脚号/封装推导；QFP 方向单测 |
| 实例 `removedParameters`/`parameterOverrides` 解析不完整 | 读取端统一解析；I2C1/TIM3/USART3 断言 |
| `SYSCLK` mux 被误当普通 parent | 只用 `consumerPaths`；候选值不作为活动路径 |
| 时钟输入缺失 | 显示 unknown，不填默认 |
| 语义损坏包被完整性检查提前拦截 | 测试包必须清单/哈希自洽 |
| 安装目录被修改后缓存仍显示旧数据 | 首版无 DTO 缓存；每次读取校验目录、清单和实际文件缓冲区，改动即 `skill_tampered` |
| STK 样例实际初始化 USART2/PA2/PA3 | 用 E 系列 SDK 隔离副本准备 USART1/PA9/PA10/115200 基线 |
| `knowledge_query` 缺少受信审阅 | T4 默认不用；若用需先补 `knowledge-reviews.json` 对应指纹 |
| Agent proposal 被当写入或跨轮残留 | proposal 只读绑定轮次；写入走现有权限/Diff |
| 旧 `sys_user` 有 RuoYi 冗余列/演示账号 | 桌面只采集/展示核心字段；生产清理 admin/ry |
| `local_only` 包不能上线 | 首版只本地导入 |

## 10. 评审问题

1. 是否同意首版退出条件收为“本地包三视图 + 固定 Keil 工程 USART1 证据链”？
2. 是否同意账号联调独立、T0–T4 不依赖登录？
3. 是否同意外设由读取端解析实例定义，React 只做一套 schema 渲染器？
4. 是否同意时钟只用 `consumerPaths`，有工程证据才高亮/计算？
5. 是否同意 USART1 的 proposal 只读、build 独立显示？
6. 是否同意电源/地脚不要求 `port`/functions？

## 11. 文档与检查

- 本文件是评审稿；评审通过后按 `mcu-doc` 更新 `docs/product.md` 和子系统文档。
- 实现阶段检查：`pnpm lint`、`pnpm typecheck`、相关单测；文档阶段 `pnpm verify:docs`。
- 桌面 E2E 仅在用户明确要求时运行。
