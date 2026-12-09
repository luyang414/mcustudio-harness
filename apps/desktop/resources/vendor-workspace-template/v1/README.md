# 最小厂商仓模板

从仓根运行 `pnpm example:verify`。也可以直接运行 `node examples/minimal-series/verify.mjs`。示例已用 Node.js `24.22.1` 和 pnpm `12.26.0` 验证。生成目录是 `build/example/run-*/`，命令打印两料号基础包 ZIP（`foundation`）、单任务格式样例、Viewer 批次、引脚查询结果和工程静态验证回执的位置。

首次制作真实系列或工程模板时，先读[厂商制作指南](docs/vendor-production.md)，确定首轮覆盖、两个模块的输入输出和验收方式。

- 制作实际系列时填写根目录 `vendor.json`，把 `templates/series/` 的登记骨架放入 `knowledge/mcu/<vendor>/<series>/`。将授权资料放到 Git 忽略的 `inputs/raw/`，解析和构建时显式传入 `--sources-root inputs/raw`，按实际手册登记并实现脚本。示例中的合成表格、覆盖基准、确认记录示范、解析器和构建入口位于 `examples/minimal-series/`。
- 系列基础包验收后，按[外设参考库](references/peripherals/README.md)选择最接近目标实例的参数版本，并根据目标手册、SDK 和资源证据裁剪。
- `vendors/<vendor>/project-generate/` 提供待填写的工程模板骨架。可运行的参考生成器及其来源与许可位于 `examples/minimal-series/reference/`。厂商根据自己的 SDK、Core 与 IDE 布局实现实际模块。
- 在仓根执行 `pnpm review:serve`，打开验证输出中的 `viewerUrl`，可查看此示例的复核批次。若 `5173` 已占用，执行 `pnpm review:serve --port 5174`，将批次链接中的端口改为 `5174`。
- 样例使用合成器件和 SDK。确认记录由验证脚本按预期结果生成，工程回执覆盖 `plan → create → verify`。实际安装和原生编译使用真实系列交付物。

`workspace-template.json` 记录建仓输入快照的版本、源码提交与文件摘要。`vendor.json` 是纳入快照的身份种子，建仓时按实际厂商填写。其中 `template.version` 表示厂商仓骨架的代际版本，独立于快照的发行版本。
