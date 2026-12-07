# 厂商制作指南

首次制作真实系列时，先核对 `vendor.json`、目标完整料号与封装、授权资料及版本。根据任务给出一份短方案，说明首轮覆盖的表和外设、解析与构建入口、首个工程模板支持组合及验收方式。已有可用登记和脚本时沿用它们。只有缺项会影响产物时才请用户补充，例如 SDK 版本、官方工程或板卡资料。

## 系列知识包

1. 以 `templates/series/` 为起点，在 `knowledge/mcu/<vendor>/<series>/` 登记 `module.json`、`sources.json` 和 `tasks/<id>.json`。手册、SDK 和板卡资料放在 `inputs/raw/`，命令显式传 `--sources-root inputs/raw`。登记资料相对路径、版本、摘要和适用范围。SDK 登记带版本的解压目录及实际用到的相对文件，按示例 `sources.json` 记录 `files[]` 与 `sha256-tree` 摘要。
2. 先从手册确定产品规格整表及目标封装的引脚与复用整表，再为首个外设用例补齐时钟路径和 SDK 依据。厂商按原件选择提取工具、实现解析和转换脚本，保留原厂名称，每条事实附原文定位。将料号、内存、启动、链接、库及工具链所需的参数写入系列 profile。遇到缺证或冲突，记录位置和受影响的事实。
3. 用仓内 `prepare` 和 `knowledge:build` 生成、校验候选。在 Viewer 对照原件复核整表和外设证据，取得当前批次确认后归档，保留版本和内容指纹。`examples/minimal-series/verify.mjs` 展示登记、脚本、候选查询及打包的完整连接方式。

## 固件工程模板

1. 在 `vendors/<vendor>/project-generate/` 从 `template.json` 骨架开始。参考当前厂商登记的 SDK 和官方工程，确定生成入口、厂商共用 Core 和 IDE 布局。明确启动文件、链接配置、编译宏、源文件与工具链所需器件支持包的来源。`examples/minimal-series/` 展示生成器和支持组合的写法。
2. **系列知识包提供 SDK 和 `references/knowledge/project/profiles/<SERIES>.json`，工程模板提供生成器、Core 和 IDE 布局。** 用同一候选包的 SDK 与 profile 预检首个组合，核对系列、完整料号、封装、库、工具链、SDK 版本及所需器件支持包。按 `project-generate/1` 获得 `planHash`，按该计划创建工程，再用 `verify` 检查实际生成物。逐项处理警告，并核对生成的时钟配置。
3. 用目标工具链编译确认后，将验证过的组合登记到 `supports[]`。实际交付时使用厂商仓的正式打包入口，工程模板与知识包独立归档。工程模板的 `template-manifest/1` 声明 `supports[]`、模板 Skill、生成器入口、文件摘要与内容指纹。安装与原生编译分别记录实际结果。
