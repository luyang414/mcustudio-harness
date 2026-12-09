# 固件工程模板

从厂商仓根开始。模板目录为 `vendors/<vendor>/project-generate/`。先确认一组实际支持的料号、封装、库、工具链、器件包和 SDK 版本。读取已验收知识包内的 SDK 登记和 `references/knowledge/project/profiles/<SERIES>.json`，比对原厂工程的器件名、启动、链接和内存配置。

1. 用原厂 SDK、原厂工程和有来源说明的参考实现准备本厂商的生成器、Core 和 IDE 布局。在 `template.json` 登记支持组合，保留许可。用 `pnpm example:verify` 查看合成示例的生成器调用和 `project-request.json` 结构。
2. 用匹配知识包的资料目录执行生成器 `plan`、`create`、`verify`。用同一个请求和预览计划摘要，在空目标目录生成工程。保留三个回执并运行已选的工具链。对照生成的工程配置、日志和镜像确认支持项。
3. 通过本仓模板打包入口生成 `template-manifest/1` 归档，再解包校验支持组合、`SKILL.md`、其引用、生成器入口、逐文件摘要及内容指纹。若该入口尚缺，先实现并用合成 Example 真正生成归档进行验证。
4. 将工程模板和知识包分别交付。用隔离 Studio 资源库安装归档，绑定两份资源并在会话中读取模板 Skill 正文和至少一份引用。留下归档 SHA-256、工程锁及生成、编译回执。

生成器遵循示例 CLI 契约时，从仓根运行以下命令。用 `plan` 输出的 `planHash` 替换后两条命令中的摘要。复跑前先检查请求与模板、知识包指纹，已有生成目录保留供核对。

```text
node <生成器入口> plan --request <请求JSON> --pack <模板目录> --data <知识资料目录>
node <生成器入口> create --request <请求JSON> --pack <模板目录> --data <知识资料目录> --expected-plan-hash <计划摘要>
node <生成器入口> verify --request <请求JSON> --pack <模板目录> --data <知识资料目录> --expected-plan-hash <计划摘要>
```
