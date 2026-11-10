# M0-C 证据：样式资产复用

- 日期：2026-11-10
- 输入：DSH `ui-theme/src/styles/*`（8 CSS + 3 woff2 + OFL）、`ui-primitives/src/*.module.css`（42 个）
- 产出：`poc/m0/C/{vite.config.ts,index.html,probe.cjs,verify.ts,src/*}`、`out/site/`

## 命令与退出码

```text
NODE_OPTIONS= pnpm exec vite build --config poc/m0/C/vite.config.ts   # exit 0
pnpm exec tsx poc/m0/C/verify.ts                                     # exit 0
PASS token references all resolve to definitions (7ms)
PASS no reference-brand residue in copied assets or bundle (8ms)
PASS negative: brand scanner catches a planted asset (1ms)
PASS built site exists (0ms)
PASS electron renders with resolved tokens and hashed module class (920ms)
```

## 结果

- 51 个 CSS 文件：定义 415 个 token，引用 142 个，**未定义 0 个**（`evidence/tokens.json`）。
- 构建产物：`index-*.css` 27.97 kB、`index-*.js` 59.57 kB、3 个 Montserrat woff2。
- Electron 计算样式（`evidence/style-probe.json`）：
  - `color: rgb(15, 17, 21)`（token 生效）
  - `background: rgb(245, 246, 247)`（页面背景 token 生效）
  - `radius: 12px`、`buttonRadius: 12px`
  - `buttonClass: _button_1ulci_2`（CSS Modules 哈希生效）
  - 截图：`evidence/screenshot.png`

## 负向证据 / 去品牌化

- 首次扫描命中 5 个文件含 `deepseek`（token 名 `--dsw-static-deepseek-*` 与注释），断言 exit 1。
- 处理：全局重命名 `--dsw-static-deepseek-*` → `--dsw-static-brand-*`（引用同步），并清理注释中的参考品牌字样；重建后扫描 0 命中。
- 扫描器自检：写入含 `DeepSeek` 的 fixture 能检出（否则 exit 1）。
- 未复制 `ui-brand-official` 任何资源；字体仅 Montserrat（SIL OFL，许可文件随资产保留）。

## 已知限制

- 只验证 token/CSS Modules/字体；未验证深色主题、`prefers-color-scheme`、RTL。
- `fontFamily` 计算值为 `"Noto Sans SC"`，说明 `brand-font.css` 只提供 @font-face 与类，未全局套用；S1 需在壳层显式绑定。
- 42 个模块只实际渲染了 Button 一个；其余仅通过构建与 token 扫描，未逐一挂载验证。
