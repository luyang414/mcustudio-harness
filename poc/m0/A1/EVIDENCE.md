# M0-A1 证据：打包 `:dir`

- 日期：2026-11-10
- 输入：Electron 44.7.0（本地 `node_modules/electron/dist`）、electron-builder 26.17.0、自有 stub app
- 产出：`poc/m0/A1/{app,builder.config.mjs,verify.ts}`、`out7/win-unpacked/McuStudio Harness.exe`

## 命令与退出码

```text
NODE_OPTIONS= pnpm exec electron-builder --config poc/m0/A1/builder.config.mjs \
  --config.directories.output=poc/m0/A1/out7 --win dir --publish never   # exit 0
pnpm exec tsx poc/m0/A1/verify.ts                                        # exit 0
PASS packaged :dir binary exists (0ms)
PASS packaged app boots with overridden productName (391ms)
PASS negative: builder config must not import DSH scripts (0ms)
```

证据：`evidence/packaged-app.json`

```json
{ "name": "McuStudio Harness", "version": "0.0.1", "title": "McuStudio Harness", "packaged": true }
```

## 三个必须记住的坑（都已在 PoC 内规避）

1. **宿主环境带 `ELECTRON_RUN_AS_NODE=1`**：打包应用会以纯 Node 模式启动，`require('electron')` 返回路径字符串、`app.whenReady` 不存在。启动子进程前必须删除该变量（`verify.ts` 已做）。
2. **`builder.productName` 不会改变运行时 `app.getName()`**：Electron 44 读取 asar 内 package.json 的 `productName`，实测仍返回包名；需在薄入口 `app.setName('McuStudio Harness')`（已做），builder 的 `productName` 只负责产物命名。
3. **electron-builder 解压临时目录时会 `fs.rm`**：本机文件锁导致 `win-unpacked.tmp` 重命名失败（`EBUSY default_app.asar`）。用 `electronDist` 指向已安装的 Electron，跳过下载/解压（已做）。

## 负向证据

- 配置中禁止出现 `deepseek-harness` / `@deepseek-ai` 引用：断言存在即 exit 1（当前 0 处）。
- 首次以默认 env 启动：`app.getName()` 返回 `mcustudio-harness-poc`，断言失败，证明覆盖检查有效。

## 已知限制

- 只验证 `:dir`，未验证安装器（A2）、签名（A3）。
- 宿主 fs 层无法删除旧产物目录（`safe-delete` 失败关闭），PoC 采用新目录 `out2…out7`；产品构建需在 CI 干净环境执行。
