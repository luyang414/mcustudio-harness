# 知识运行时随包交付

本页定义知识能力的安装资源：固定版本受管 Python、依赖、执行器、本地 Schema 与通用流程 Skill 怎样随 Windows 安装包交付、怎样核验，以及打包后 Host 从哪里读它们。系列知识库 Skill 按项目 `.agent/` 安装，不进入安装包。查询协议与上下文生命周期见[知识会话](knowledge-session.md)，受管资产安装见[知识资产](knowledge-assets.md)。

## 资源布局

安装包把知识资源放在 `<安装目录>/resources/knowledge/`，与 `resources/app/` 并列。目录由 `scripts/knowledge-resources.ts` 生成，`manifest.json` 是该目录布局、版本与哈希的唯一事实来源；代码和文档都不复制具体路径。

| 路径 | 内容 |
|---|---|
| `manifest.json` | `mcu-desktop-knowledge-resources/0.1` 清单：入口、解释器、Skill 根、Schema 根、运行时与依赖版本、逐文件 SHA-256、两级指纹 |
| `NOTICE.md` | 运行时与依赖的来源和许可 |
| `runtime/` | 受管 CPython 发行物（`python.exe`、`python312.dll`、`python312.zip` 等）与 `Lib/site-packages/` 下的固定依赖 |
| `runtime/python312._pth` | 解释器路径清单：只列本资源目录内的 stdlib、`site-packages` 与执行器目录，不读系统 Python、用户 `site-packages` 或 `PYTHONPATH` |
| `licenses/<发行物>/` | 依赖轮子附带的许可原文 |
| `engine/` | 仓库 `resources/knowledge-engine/` 的固定副本：入口 `knowledge/local_query/kb_local_query.py`、`knowledge/tools/` 判定实现与 `docs/mcu-studio/design/` 本地 Schema |
| `skills/` | `mcu-project-workflow`、`mcu-peripheral-config`、`mcu-clock-tree` 及 Reference（过渡期通用 Skill；系列知识库 Skill 按项目 `.agent/` 安装） |

`engine/` 保留设计仓的上级目录结构，是因为固定入口用 `Path(__file__).parents[2]` 解析本地 Schema，打包不改执行器源码。`manifest.json` 的 `entry`、`schema`、`skills` 字段记录实际路径，桌面主进程与 Host 都从清单推导，不在别处硬编码。

## 固定版本与来源

`scripts/knowledge-runtime.lock.json` 固定全部外部输入，任何漂移都在暂存阶段失败：

| 输入 | 固定方式 |
|---|---|
| 受管运行时 | 官方 CPython `3.12.10` Windows embeddable 发行物；记录下载 URL、SHA-256 与许可（PSF-2.0） |
| Python 依赖 | `jsonschema 4.26.0` 及其闭包（`attrs`、`jsonschema-specifications`、`referencing`、`rpds-py`、`typing-extensions`）；每个轮子记录文件名、URL 与 SHA-256 |
| 执行器与 Schema | 仓库 `resources/knowledge-engine/` 的 7 个文件逐个记录 SHA-256（入口、Schema 注册表、`kbq.py`、`kbq_assessment.py`、三份 Schema）；受控构建默认从这里取，不读开发机设计仓 |
| 知识 Skill | 过渡期三层通用 Skill 来自应用仓库 `apps/agent-host/resources/knowledge-skills/`；系列知识库 Skill 按项目 `.agent/` 安装，不进入安装包 |

禁止用系统 Python 或用户 `site-packages` 充当运行环境：解释器隔离由 `_pth` 保证，核验会检查 `sys.path` 全部落在资源目录内。

## 打包后启用

知识能力仍然默认关闭，只有 `MCU_KNOWLEDGE=1` 才由 Coding 组合根注册工具与 Skill。打包后 Main 读安装目录清单，把默认值注入 Host 环境（已显式设置的值优先）：

| 变量 | 打包后默认值 |
|---|---|
| `MCU_KNOWLEDGE_ENTRY` | `<resources>/knowledge/<manifest.entry.path>` |
| `MCU_KNOWLEDGE_PYTHON` | `<resources>/knowledge/<manifest.python.path>` |
| `MCU_KNOWLEDGE_SKILLS` | `<resources>/knowledge/<manifest.skills.root>` |
| `MCU_KNOWLEDGE_MANIFEST` | `<resources>/knowledge/manifest.json` |

清单缺失、格式不符或路径指向安装目录外时 Main 不注入任何变量（知识调用按配置原因失败），启动、工具集、Skill 目录和普通 Coding 保持原路径。知识包、索引、工程绑定与调用历史都写在用户级目录（`MCU_PREFERENCE_DIR` = Electron `userData`）的 `knowledge/` 下；安装目录只读。

## 运行环境指纹

固定入口回执里的 `execution_profile` 覆盖执行器版本与构建指纹、实现注册表三元组、解释器版本，以及它自己算出的 `runtime_fingerprint`（解释器版本、实现、平台与 `jsonschema` 版本）。受管运行时发行物与依赖轮子的锁定只在应用清单里，因此 Host 在该档案上追加 `distribution`：

| 字段 | 含义 |
|---|---|
| `distribution.id` / `version` | 清单声明的分发身份（`mcu-kb-managed-runtime` / 清单版本） |
| `distribution.content_fingerprint` | 清单 `fingerprints.runtime`：解释器身份 + 分发指纹 |
| 清单 `fingerprints.distribution` | 运行时发行物 + 依赖轮子 + 执行器/Schema/Skill 文件的规范化摘要 |

历史重放比较完整档案：运行时、依赖或执行器换版会得到 `execution_profile_unavailable`，不会静默复用旧结论。配置了 `MCU_KNOWLEDGE_MANIFEST` 但清单不可读或格式不符时知识调用失败关闭（`knowledge_unavailable`），普通 Coding 不受影响。

## 构建与核验

| 命令 | 作用 |
|---|---|
| `pnpm knowledge:resources:fetch` | 按锁文件取回官方发行物与依赖轮子到 `.cache/`（哈希不符即拒绝）；产线可用 `MCU_KNOWLEDGE_RUNTIME_MIRROR` 指向 python.org 镜像 |
| `pnpm knowledge:resources:stage` | 生成 `.cache/knowledge-runtime/staged/`：解压运行时、安装轮子、复制执行器/Schema/Skill、写 `NOTICE.md` 与 `manifest.json` |
| `pnpm knowledge:resources:verify` | 核验暂存目录：清单、逐文件哈希、未登记文件、入口/解释器/Skill/Schema、指纹、解释器隔离与固定入口离线调用 |
| `pnpm desktop:pack:win` | 普通 Windows 出包：不暂存、不要求、不内置知识资源；普通 Coding 与 D-04 交付不依赖知识能力 |
| `MCU_KNOWLEDGE_PACK=1 pnpm desktop:pack:win` | 受控知识包构建：先核验暂存资源，打包后再核验安装产物里的 `resources/knowledge` |

`MCU_KNOWLEDGE_PACK=1` 时，`stage` 默认从仓库 `resources/knowledge-engine/` 复制执行器与 Schema，并按锁文件 SHA-256 核对；`MCU_KB_DESIGN_ROOT` 只用于显式覆盖，覆盖源同样必须逐文件匹配锁文件哈希。`MCU_KB_SAMPLE_ROOT` 指向本机导入的 `local_only` 样本时，打包核验额外跑 `context`、`facts` 与 `assess`；样本不进安装包。

核验失败按固定前缀给出诊断，退出码 1：

| 诊断 | 含义 |
|---|---|
| `resources_missing` / `manifest_missing` | 安装包没有知识资源或清单 |
| `hash_mismatch` / `size_mismatch` / `missing_file` | 文件与清单不一致 |
| `unregistered_file` | 目录里有未登记文件（例如缓存或源码） |
| `skill_missing` / `schema_missing` / `entry_missing` / `python_missing` | 布局缺件 |
| `fingerprint_mismatch` | 清单指纹与其内容或实测解释器不符 |
| `runtime_mismatch` / `dependency_mismatch` / `runtime_not_isolated` | 解释器版本、依赖版本或路径隔离不成立 |
| `entry_probe_failed` | 固定入口没有按契约回答空调用（离线执行器不可用） |
| `sample_call_failed` | 本机样本的 `context`/`facts`/`assess` 未成功 |

## 许可与来源

CPython 按 PSF-2.0 随包交付（发行物自带 `LICENSE.txt`）；六个依赖轮子均为 MIT 或 PSF-2.0，许可原文复制到 `licenses/`。详表见安装目录的 `knowledge/NOTICE.md` 与仓库 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)。

## 限制

- 受管运行时是 `win-amd64` 发行物，暂存与核验只在 Windows 执行；其他平台打包会以 `unsupported_platform` 失败。
- 运行时发行物需联网取回一次并缓存到 `.cache/`；离线环境必须预先准备同哈希缓存，不能用系统 Python 顶替。
- 普通 Windows 出包不内置 `resources/knowledge/`；只有 `MCU_KNOWLEDGE_PACK=1` 的受控构建携带知识资源，因此安装包大小与普通交付路径互不影响。
- 安装验收（断网、无全局 Python 的实机安装）不在本页流程内；产物与复跑步骤见[测试与检查](../testing.md#知识运行时随包资源)。
