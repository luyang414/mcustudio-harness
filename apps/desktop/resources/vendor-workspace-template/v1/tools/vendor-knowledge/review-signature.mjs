import assert from 'node:assert/strict'
import { createPublicKey, verify } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'
import { repoRoot } from '../build/series.mjs'

export const coverageSignatureName = 'coverage-confirmation.sig'

export function verifyMaintainerSignature(bytes, signature) {
  const configured = process.env.MCU_VENDOR_REVIEW_PUBLIC_KEY ?? ''
  assert.ok(isAbsolute(configured), 'MCU_VENDOR_REVIEW_PUBLIC_KEY 需要指向工作区外可信的 Ed25519 公钥')
  const file = realpathSync(configured)
  const path = relative(realpathSync(repoRoot), file)
  assert.ok(isAbsolute(path) || path === '..' || path.startsWith('..' + sep), '维护者公钥必须由工作区外的发布环境配置')
  const key = createPublicKey(readFileSync(file))
  assert.equal(key.asymmetricKeyType, 'ed25519', '维护者公钥必须是 Ed25519')
  assert.ok(signature.length === 64 && verify(null, bytes, key, signature), '维护者确认签名不符')
}
