# 本地制作命令

在仓库根目录运行。把 `SERIES` 换成 `mcu/<vendor>/<series>`，把 `PART`、`PACKAGE` 和 `TASK` 换成登记值。`SOURCES` 是授权的本地资料根目录。新建运行时，`RUN` 的父目录应已存在，命令创建 `RUN`。恢复已有运行时，使用原来的 `RUN`。

```text
node tools/vendor-knowledge/prepare.mjs --series SERIES --part PART --package PACKAGE --task TASK --sources-root "SOURCES" --run-dir "RUN"
pnpm knowledge:build --series SERIES --sources-root "SOURCES" --run-dir "RUN"
```

`prepare` 写入 `parse-request.json` 并记录解析入口、执行参数、退出状态、当次资料及结果摘要。`parse-run.json` 记录首次解析结果。`knowledge:build` 从指定运行目录读取请求和当前结果，在通过组包与查询回归后写入 `RUN/candidate/<skill_id>/` 和 `RUN/candidate.json`。需要指定独立产物目录时可传 `--out`。失败后比对退出状态和结果摘要，已有回执对应它记录的那次成功构建。

对于登记为 `datasheet` 或 `reference` 的 PDF，可按原厂信号名查找，再查看完整页。`SOURCE_ID` 取自请求中的 `sources[].id`。命令校验原件摘要，输出可作为 `match` 的原文，内部空格需保留。PDF 读取需要 Python 和 PyMuPDF。

```text
node tools/vendor-knowledge/read-pdf.mjs --request "RUN/parse-request.json" --sources-root "SOURCES" --source SOURCE_ID --find "VENDOR_SIGNAL"
node tools/vendor-knowledge/read-pdf.mjs --request "RUN/parse-request.json" --sources-root "SOURCES" --source SOURCE_ID --page PDF_PAGE
```

补证时修改 `RUN/parse-result.json` 内报错字段的 `evidence`。PDF 引用填写 `sourceId`、`page`、`locator` 和 `match`，定位文字取自该页表格或小节。SDK 引用沿用登记的相对路径、文件行号和原文。原件版本与任务确需更换时，先更新登记，再建立新的运行目录。

## 候选包复核

候选构建完成后，在厂商设计仓根目录启动随仓的复核页。它只读取本仓 `viewer/` 和本次暂存的批次，不需要其他仓库的前端 checkout：

```text
node tools/vendor-knowledge/serve-review.mjs --port 5173
```

另开终端生成复核文件和批次链接。`--viewer-dir` 默认指向本仓 `viewer/`；如果复核页服务使用其他端口，用 `--viewer-port` 指定实际端口。

```text
node tools/vendor-knowledge/review.mjs --run-dir "RUN" --viewer-port 5173
```

在浏览器打开命令输出的批次链接，复核页会自动加载本次的 `review.json`。维护者对照原件核对产品表、封装引脚与 AF 整表，再检查外设用例的时钟路径和 SDK 依据。填写维护者和采信依据或需修正项，再将复制的 JSON 发回会话。批次摘要绑定请求、来源、解析结果和实际候选数据。手动导入时使用原运行目录中的 `RUN/review.json`。

把确认暂存为 `RUN/confirmation.json`，校验成功后将原 JSON 保存到系列的 `reviews/<任务>-<批次摘要>.json`。打包使用已保存的记录。构建使用 `--out` 时，下列命令与生成复核文件的命令都要通过 `--skill-dir` 指定实际候选包目录。

```text
node tools/vendor-knowledge/review.mjs --run-dir "RUN" --confirmation "RUN/confirmation.json"
node tools/build/pack-release.mjs --series SERIES --skill-dir "RUN/candidate/SKILL_ID" --review-run "RUN" --review-confirmation "REVIEW_RECORD"
```

工具在打包前用拟归档目录重算复核，检查系列登记、确认范围、结论和包内文件。脚号、复用或证据变化后，重新生成复核文件并请维护者确认。试点的 `local_only` 归档用于本机验证。

已有独立的 Studio 查询审核登记时，可显式传 `--reviews <文件>`，也可通过 `KNOWLEDGE_REVIEWS` 指定。该登记只用于本地发布目录的 `queryReviewed` 字段。维护者的候选确认仍通过 `--review-confirmation` 提供。
