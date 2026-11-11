/** 上下文注入三防线：实现位于 runtime-pi，context-engine 只复用同一份逻辑。 */

export {
  mayAuthorize,
  neutralizeReservedMarkers,
  STATUS_MARKER,
  UNTRUSTED_TAG,
  wrapUntrusted,
  type ContextAuthority,
} from '@agent-desktop/runtime-pi'
