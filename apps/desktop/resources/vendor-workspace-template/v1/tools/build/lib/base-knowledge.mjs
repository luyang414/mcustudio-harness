import assert from 'node:assert/strict'
import { contentFingerprint, listFiles, sha256Bytes } from './studio-assets.mjs'
import { readSourceFile } from '../../vendor-knowledge/sources.mjs'

export const basePackageManifestPath = 'references/knowledge/base-package-manifest.json'
export const basePackageIpsPath = 'references/knowledge/base-package-ips.json'
const chunksPath = 'references/sources/chunks.jsonl'

function checkBaseManifest(bytes, binding, target) {
  const { content_fingerprint: fingerprint, ...manifest } = JSON.parse(bytes)
  assert.equal(manifest.package_id, binding.packageId, '基础包 ID 不符')
  assert.equal(manifest.version, binding.version, '基础包版本不符')
  assert.equal(fingerprint, binding.contentFingerprint, '基础包指纹不符')
  assert.equal(contentFingerprint(manifest), fingerprint, '基础包清单指纹不符')
  assert.equal(manifest.target.series, target.series, '基础包不适用当前系列')
  assert.ok(manifest.target.parts.includes(target.part), '基础包不包含目标料号')
  assert.ok(Array.isArray(manifest.capabilities) && manifest.capabilities.length === 0, '需要系列基础包')
  return manifest
}

export function readBaseKnowledge(root, binding, target) {
  const manifest = checkBaseManifest(readSourceFile(root, 'manifest.json'), binding, target)
  const paths = listFiles(root, { exclude: ['manifest.json'] }).map(({ path }) => path)
  assert.deepEqual(paths, manifest.files.map(({ path }) => path).sort(), '基础包文件清单不符')
  const files = new Map()
  for (const { path, bytes, sha256 } of manifest.files) {
    const content = readSourceFile(root, path)
    assert.ok(content.length === bytes && sha256Bytes(content) === sha256, '基础包文件摘要不符：' + path)
    files.set(path, content)
  }
  const info = files.get('references/knowledge/devices/' + target.part + '/info.json')
  assert.equal(JSON.parse(info).package, target.package, '基础包不包含目标封装')
  return files
}

export function verifyInheritedKnowledge(root, binding, target) {
  const manifest = checkBaseManifest(readSourceFile(root, basePackageManifestPath), binding, target)
  // These files carry the overlay's own Skill, identity, scope, sources, or instance parameters.
  const overlayFiles = new Set([
    'SKILL.md', 'references/query-contract.md', 'references/sources/manifest.json',
    'references/knowledge/manifest.json', 'references/knowledge/coverage.json',
    'references/knowledge/evidence-map.json',
  ])
  const ipsPath = 'references/knowledge/devices/' + target.part + '/ips.json'
  for (const { path, bytes, sha256 } of manifest.files) {
    if (overlayFiles.has(path)) continue
    const published = readSourceFile(root, path)
    const content = path === ipsPath ? readSourceFile(root, basePackageIpsPath)
      : path === chunksPath ? published.subarray(0, bytes) : published
    assert.ok(content.length === bytes && sha256Bytes(content) === sha256, '基础包继承文件摘要不符：' + path)
    if (path === ipsPath) {
      const sharedInstances = input => {
        const parsed = JSON.parse(input)
        const instance = parsed.instances[target.instance]
        assert.ok(instance, '专项实例不在基础包实例中：' + target.instance)
        delete instance.profile
        delete instance.guide
        return parsed
      }
      assert.deepEqual(sharedInstances(published), sharedInstances(content), '专项改动了基础包的共享实例数据')
    }
  }
}
