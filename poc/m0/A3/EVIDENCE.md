# M0-A3 证据：签名 + 时间戳 + 差分更新

- 日期：2026-11-10
- 输入：openssl 自签证书（`CN=McuStudio M0 PoC`，EKU=codeSigning）；Sectigo RFC3161 时间戳；electron-builder NSIS
- 产出：`poc/m0/A3/{builder.config.mjs,diff.ts}`、`out3/`（v0.0.1 已签）、`out-v2/`（v0.0.2）、`evidence/`

## 命令与退出码

```text
CSC_LINK=.../sign/cert.pfx CSC_KEY_PASSWORD=poc-pass NODE_OPTIONS= \
  pnpm exec electron-builder --config poc/m0/A3/builder.config.mjs --win nsis --publish never   # exit 0
pnpm exec tsx poc/m0/A3/diff.ts                                                                # exit 0
PASS latest.yml sha512 matches installer (138ms)
DEFECT differential fetched 100% (120414168/120414168 bytes, reused 0 blocks)
PASS differential download reuses local blocks and fetches the rest (1752ms)
PASS negative: tampered latest.yml sha512 is rejected (132ms)
PASS signed installer has a timestamped signature (0ms)
```

## 签名证据（`evidence/signtool-verify.log`）

- `signtool verify /pa /v` 输出：`The signature is timestamped: Tue Nov 10 13:57:26 2026`
- 时间戳链：`Sectigo Public Time Stamping Signer R37` → `CA R41` → `Root R46` → `USERTrust RSA`（可选信任链完整）
- 签名者链：自签根 `McuStudio M0 PoC`，因根不受信而 `SignTool Error: A certificate chain processed, but terminated in a root` —— **符合"未实签、仅链路验证"的标注要求**。
- `latest.yml` 生成，含 `sha512` 与 `size`（120,414,168 B）。

## 差分更新证据（`evidence/differential.json`）

```json
{ "blocks": 5770, "reusedBlocks": 0, "downloadedBlocks": 5770,
  "servedBytes": 120414168, "fullBytes": 120414168, "ratio": 1 }
```

- 机制验证通过：blockmap（gzip）解析 → 按块 Range 请求 → 重组 → sha512 与 `latest.yml` 一致；篡改 `sha512` 后校验拒绝。
- **有效性缺陷**：仅改一行 HTML，5770 个块全部失效，差分量 = 全量。
  原因：NSIS 安装包是单个 LZMA 固实压缩体，任何改动都会破坏块级局部性。结论：**blockmap 差分对 NSIS 单文件产物基本无效**，S1 需评估 asar unpack + 文件级差分、zip/MSIX 分发，或接受全量更新。

## 已知限制

- 未使用受信任 CA 证书，未做真实发布签名；安装包在用户机器上仍会触发 SmartScreen。
- 未验证 electron-updater 客户端行为（PoC 自研 Range 下载器验证了服务端 blockmap 与校验链路）。
- 未验证回滚（v0.0.2 → v0.0.1）与增量安装。
