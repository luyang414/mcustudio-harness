# embeddedskills v0.3.0 选择性移植计划

> **实施时**使用 `superpowers:executing-plans` 按任务推进。J-Link 和 Keil 各自带回归用例、操作说明和来源记录，可独立评审与交付。

**目标**　让 J-Link 的烧录成功回执来自本次下载证据，让 Keil 只对当前项目和 Target 已验证的产物放行烧录。

**范围**　首批修改内置 J-Link、Keil 的 Python CLI、离线测试和必要的操作指引。继续使用 `firmware-workflow`、`read_skill`、`exec_command` 与 Host 审批。第二批限定在 Workflow、Keil 和 J-Link 试点工具配置解析，再依据结果确定扩展范围。产品、运行和权限依据见[产品与验收](../../product.md)、[Pi 运行时](../../subsystems/runtime-pi.md)和[安全](../../security.md)。

**来源**　随包底本为 v0.2.0 的 `5d61e96268f10249b3dc1513aa253df86c8ef263`，首批按 v0.3.0 的 `2544b2d27990f832a68c95a7c731f5890e679dc8` 中实际移植的文件记录来源。 [随包文件清单](../../../scripts/embeddedskills-files.json) · [版本差异](https://github.com/zhinkgit/embeddedskills/compare/v0.2.0...v0.3.0)

## 第一批 · 修复烧录结果与放行条件

开始每项前，检查目标文件的暂存和未暂存差异，以当前工作树的 `.mcustudio/embeddedskills` 路径为基线。使用临时工作区、模拟子进程和合成工具日志，记录改动前失败用例以及改动后的结果。

### 任务 1 · J-Link 只凭本次下载判定烧录成功

**文件**　修改 [jlink_exec.py](../../../apps/agent-host/resources/embeddedskills/jlink/scripts/jlink_exec.py) 和 [J-Link Skill](../../../apps/agent-host/resources/embeddedskills/jlink/SKILL.md)。新增 `apps/agent-host/resources/embeddedskills/jlink/tests/test_jlink_flash.py`。移植来源见[上游修复](https://github.com/zhinkgit/embeddedskills/commit/44f8fa2c5370b1128312bd8d066fe1a90dce41d0)。

- [x] 用现有 CLI 入口和模拟的 `subprocess.run` 建立回归。测试先捕获 `-CommandFile` 的内容，再返回下面的退出码及 stdout/stderr。断言 JSON 回执、CLI 退出码和 `last_flash` 写入结果。

  | 模拟结果 | 预期 |
  | --- | --- |
  | HEX、BIN 的路径含空格，日志有本次下载成功记录，退出码为 0 | Commander 脚本中固件路径完整带引号；BIN 地址原样传递；回执成功并写入 `last_flash` |
  | 退出码为 0，输出为空，或只有连接阶段的 `O.K.` | 失败，保留本轮日志线索，`last_flash` 无新增记录 |
  | 下载段有成功提示，同时 stderr 表示编程失败 | 失败，回执包含失败原因 |
  | 下载段有成功提示，退出码非零 | 失败，保留原生退出码 |
  | 路径含引号或换行，或 BIN 缺烧录地址 | 参数错误，模拟进程调用次数为 0 |

- [x] 在 `run_jlink` 的 flash 路径校验文件参数，给 `loadfile` 和 `loadbin` 的文件字面量加引号。在下载段内解析成功标记，结合两路输出和原生退出码作出判定。失败回执沿用 `status`、`error` 和 `details` 结构；`last_flash` 由成功分支维护。给已有 `info` 或 `reset` 加一个成功用例，保护同脚本其他动作。
- [x] 更新 Skill 的成功判据，记录来源并运行定向测试。交付条件为上表通过，脚本仍接受现有参数，烧录失败具备可供会话引用的原因和证据。

### 任务 2 · Keil 按项目、Target 和产物校验放行

**文件**　修改 [keil_build.py](../../../apps/agent-host/resources/embeddedskills/keil/scripts/keil_build.py)、[keil_runtime.py](../../../apps/agent-host/resources/embeddedskills/keil/scripts/keil_runtime.py) 和 [Keil Skill](../../../apps/agent-host/resources/embeddedskills/keil/SKILL.md)，复核 [Workflow 执行指引](../../../apps/agent-host/resources/embeddedskills/firmware-workflow/references/execute.md)中的构建与产物交接。新增 `apps/agent-host/resources/embeddedskills/keil/tests/test_keil_build.py`，复用上游的模拟 UV4 夹具和回归场景。 [上游 PR](https://github.com/zhinkgit/embeddedskills/pull/22) · [v0.3.0 构建脚本](https://github.com/zhinkgit/embeddedskills/blob/v0.3.0/keil/scripts/keil_build.py)

- [x] 先用模拟 UV4 的 `-o` 输出复现两个失败用例。一个只写 `Build target` 标题，一个先写旧成功日志、再让同一 Target 重建失败。两例随后调用 `flash`，断言 `build_not_clean` 且 UV4 的模拟调用中没有 `-f`。
- [x] 给每次 UV4 调用独立日志。解析子工程和具体 Target，核对原生完成摘要、退出码及输出路径。按该 Target 的真实输出设置定位文件，用执行前后的文件指纹和生成日志识别本次产物。只在日志明确表示增量无需重建、输入摘要一致且文件仍匹配时沿用已验证产物。保留现有 `source_manifest_sha256`、`artifact_sha256` 和 UV4 发现规则。
- [x] 在 `.mcustudio/embeddedskills/state/keil.json` 下以规范化子工程路径和准确 Target 保存 `build_attempts`。每次新的 build/rebuild 在调用 UV4 前持锁保存 `pending`，结束后记录结果及通过验证的产物指纹。clean 或影响多个 Target 的动作在启动前清除对应范围的烧录资格。复用现有锁和原子写入，保证同一工作区的构建、清理、烧录预检和调用串行；记录无法可靠读写时返回失败。
- [x] 在实际调用 UV4 的 `-f` 前，于同一锁内检查最新尝试、工程文件和源码输入摘要、当前 Target 的文件路径与产物指纹。日志路径和旧 `last_build` 可作诊断或参数提示。旧工程首次需要执行一轮可验证的构建；如果这轮只是增量空跑且没有可信产物记录，回执提示执行 `rebuild`。工作区聚合工程的烧录提示改选具体 `.uvprojx`／`.uvproj` 和 Target。
- [x] 保留已有 JSON 键和日志回执。UV4 完成构建但无法证明产物归属时，回执明确说明缺少可用产物，省略未经验证的烧录路径，并保持烧录门禁关闭。同步 Skill 的状态解释和后续动作，Workflow 根据本轮回执交接实际已验证的产物。
- [x] 用同一 CLI 夹具运行以下矩阵。每条拒绝测试都断言 UV4 未收到烧录调用；成功测试验证回执中的文件与实际哈希相符。

  | 场景 | 预期 |
  | --- | --- |
  | 匹配的 ARMCC、ArmClang、C51 完成摘要，包含警告或逐次独立日志 | 按原生结果记录，成功产物可追溯至当前 Target |
  | 日志缺失、截断、指向其他 Target，或构建时输入改变 | 回执给出失败证据，无可烧录产物 |
  | 同名子工程、其他 Target、更换日志目录、共享输出目录 | 每个 Target 独立核验，历史成功或被另一目标覆盖的产物不能授权本轮 |
  | 已验证的增量空跑、首次空跑、禁用 HEX 后仍留旧 HEX | 仅复用已验证产物；首次空跑引导重建；旧 HEX 拒绝发布 |
  | 最新一次失败、超时、中断，或一次 clean／clean-first | 旧资格失效，恢复后重新验证受影响目标 |
  | 配置或源码修改、产物删除或替换、状态损坏或锁不可用 | 预检阻断，回执给出重新建立可信构建记录的动作 |
  | 同一工作区的构建和烧录交错 | 通过同步点控制两个调用的顺序，烧录取锁后检查最新记录 |

### 每项交付时核对来源和运行入口

- [x] 在 `vendor-provenance.json` 新增首批所用的 v0.3.0 移植记录，写明上游实际文件、提交和本地目标。底本条目 `EMBEDDEDSKILLS-002` 与清单的 `upstreamCommit` 仍一致。更新 `scripts/embeddedskills-files.json` 中改动和新增文件的来源及 SHA-256，文本按 LF 计算。保留 MIT 许可，运行 `pnpm vendor:render` 生成同步的 Markdown 台账。 [来源校验实现](../../../scripts/verify-vendor-provenance.ts)
- [x] 从仓库根目录先跑本项定向测试，再跑结构、离线用例和来源门禁。修改 Skill 正文后补跑 `pnpm skills:audit`。记录退出码、失败用例和跳过项。判断运行证据时，以模拟进程调用、脚本回执和工作区状态为准。 [检查矩阵](../../testing.md)

```powershell
python -B -m unittest discover -s apps/agent-host/resources/embeddedskills/jlink/tests -p test_jlink_flash.py
python -B -m unittest discover -s apps/agent-host/resources/embeddedskills/keil/tests -p 'test_*.py'
python -B apps/agent-host/resources/embeddedskills/.github/maintenance/repo_checks.py
pnpm test:skills
pnpm skills:audit
pnpm verify:vendor
pnpm verify:docs
git diff --check
```

真机验收单列。J-Link 验证实际 Commander 版本、含空格路径和下载日志格式，Keil 验证实际 UV4 日志、选定 Target 和板上结果。桌面 E2E 依照仓库的明确请求规则执行。

## 第二批 · 试点统一工具解析

- [x] 首批稳定后，用 Workflow `diagnose` 和 Keil 运行入口核对同一临时工程、同一用户配置下的有效工具路径和 `parameter_sources`。沿用当前 `tools.json`、`mcustudio.json`、显式参数和 Windows 有界发现。坏显式值返回对应来源和字段；缺配置走既有自动发现。覆盖显式参数、用户配置、工程登记、PATH／已知安装及全部缺失。Workflow 和 Keil 如需同时修改 `tool_discovery.py`，同步两份副本并由来源检查核对。 [本机工具配置](../../development.md#嵌入式工具环境) · [上游解析规范](https://github.com/zhinkgit/embeddedskills/blob/v0.3.0/docs/runtime-resolution-spec.md)
- [x] 在 J-Link 执行入口试点 `serial_no`。显式 CLI 优先，其次是项目绑定、本机默认与运行状态。把实际选到的探针来源写入回执。再用 GDB／RTT 两个入口验证各自支持的端口参数，覆盖项目值应优先和允许的 `0` 是有效值。核对 Workflow 的计划展示与对应入口的模拟原生命令参数。配置继续使用 `.mcustudio/embeddedskills` 和 Harness 现有用户目录。
- [x] 使用临时用户配置和模拟安装路径，运行 `pnpm exec vitest run apps/agent-host/tests/embedded-skills.test.ts` 与受影响的 Python 单测，再跑首批的结构、离线及来源门禁。通过标准为同一配置在诊断、模拟执行与回执中呈现一致结果，项目探针设置可覆盖本机默认，已有项目配置和自动发现按原约定可用。

## 按需纳入

| 项目 | 启动条件与验收 |
| --- | --- |
| CANsub | 有实际接入需求时将发现和显式通道规则移植到 `can-bus`。先用模拟后端测试可展示、不会被自动选中、未指定通道的发送请求在打开总线前失败，再单独做设备发现和通信验收。 [上游 PR](https://github.com/zhinkgit/embeddedskills/pull/23) |
| CI 与发布 | 若扩展承诺的 Python 版本，才为现有 Skill 检查加对应矩阵。独立发行 Skill ZIP 时复用文件清单及 SHA-256 校验，把发布自动化留在发行任务。 [上游验证流程](https://github.com/zhinkgit/embeddedskills/blob/v0.3.0/.github/workflows/_validate.yml) · [上游发布流程](https://github.com/zhinkgit/embeddedskills/blob/v0.3.0/.github/workflows/release.yml) |
