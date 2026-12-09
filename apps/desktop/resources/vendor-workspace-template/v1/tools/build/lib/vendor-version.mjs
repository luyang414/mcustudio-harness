/** 用户可见版本、内部修订和 Release Tag 的唯一解析规则。 */
const VERSION = /^([0-9][0-9A-Za-z._-]*)(?:\+([1-9][0-9]*))?$/u

export function parseVendorVersion(value) {
  if (typeof value !== 'string') throw new Error('版本号必须是字符串')
  const match = VERSION.exec(value)
  if (match === null) throw new Error(`版本号格式无效：${value}`)
  return { base: match[1], revision: match[2] === undefined ? 0 : Number(match[2]) }
}

export function releaseTag(value) {
  const { base, revision } = parseVendorVersion(value)
  return `assets-v${base}-r${revision}`
}

export function nextVendorVersion(current, existingVersions) {
  const parsed = parseVendorVersion(current)
  const revisions = existingVersions
    .map(parseVendorVersion)
    .filter(entry => entry.base === parsed.base)
    .map(entry => entry.revision)
  if (parsed.revision > 0) return `${parsed.base}+${parsed.revision + 1}`
  if (revisions.length === 0) return parsed.base
  return `${parsed.base}+${Math.max(...revisions) + 1}`
}
