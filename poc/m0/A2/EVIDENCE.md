# M0-A2 证据：NSIS 安装/卸载

- 日期：2026-11-10
- 输入：A1 stub app + `nsis` oneClick / perMachine=false
- 产出：`poc/m0/A2/{builder.config.mjs,verify.ts}`、`out/McuStudioHarness-Setup-0.0.1.exe`

## 命令与退出码

```text
NODE_OPTIONS= pnpm exec electron-builder --config poc/m0/A2/builder.config.mjs --win nsis --publish never   # exit 0
pnpm exec tsx poc/m0/A2/verify.ts                                                                          # exit 0
PASS installer is produced and named as product (0ms)
PASS silent install places product-named exe (6402ms)
PASS reinstall is idempotent (no second install dir) (10885ms)
DEFECT start-menu shortcut left behind: ...\Start Menu\Programs\McuStudio Harness.lnk
PASS silent uninstall removes exe and start menu shortcut (4020ms)
PASS installer carries no reference brand strings (196ms)
PASS negative: brand scanner detects a planted string (1ms)
```

- 安装：`/S` 静默安装到 `%LOCALAPPDATA%\Programs\<pkg-name>\`，可执行文件名为 `McuStudio Harness.exe`，开始菜单快捷方式为 `McuStudio Harness.lnk`。
- 重复安装幂等：只有一个安装目录。
- 卸载：`/S` 后 exe 与安装目录清除。

## 负向证据 / 缺陷

1. **卸载残留开始菜单快捷方式**（`evidence/defect-shortcut-leftover.json`）：exe 已删，`.lnk` 仍在。
   推测原因：NSIS 模板按包名删除快捷方式，而 `shortcutName` 用了 productName；S1 需对齐 `name`/`productName`/`shortcutName` 后复测。
2. 品牌扫描：安装包二进制内不得出现 `DeepSeek` / `deepseek-harness` / `ui-brand-official`（UTF-8 与 UTF-16LE 双检）；放入 fixture 时能检出（负向对照通过）。
3. 安装目录名使用包名 `mcustudio-harness-poc` 而非 productName —— 与快捷方式缺陷同源，列入 S1 修复项。

## 已知限制

- 未验证 per-machine 安装（需管理员）、未验证升级安装、未验证中文路径/多用户。
- 未验证代码签名下的安装（A3 只签安装包，未复测安装流程）。
