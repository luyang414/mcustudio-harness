/** ACL 后端能力探测：只回答“能否尝试”，不做授予，不产生副作用。 */

import { probeFfi } from './ffi.js'

export interface AclCapability {
  available: boolean
  platform: NodeJS.Platform
  ffi: boolean
  reason?: string
}

export interface AclProbeInput {
  platform?: NodeJS.Platform
  probeFfi?: () => { available: boolean; detail?: string }
}

export function detectAclCapability(input: AclProbeInput = {}): AclCapability {
  const platform = input.platform ?? process.platform
  if (platform !== 'win32') {
    return { available: false, platform, ffi: false, reason: `platform=${platform}` }
  }
  const ffi = (input.probeFfi ?? probeFfi)()
  if (!ffi.available) {
    return { available: false, platform, ffi: false, reason: ffi.detail ?? 'ffi-missing' }
  }
  return { available: true, platform, ffi: true }
}
