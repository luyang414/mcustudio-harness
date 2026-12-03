/** Branch glyph shared by the session-header entry and the right Sidebar guide. */
import { IconButton } from '../ui'

export function ChangesReviewIcon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="4" cy="3" r="1.6" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="12" cy="5" r="1.6" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="5" cy="13" r="1.6" stroke="currentColor" strokeWidth="1.2" />
      <path d="M4 4.6v4.2c0 1.4 1 2.2 2.4 2.6M10.5 5.2c-1.2.3-3.2.8-4.3 2.1" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

/** Session-header entry that reveals the local changes review page. */
export function ChangesReviewAction({ open }: { open: () => void }) {
  return (
    <IconButton aria-label="代码审查和变更" title="代码审查和变更" onClick={open}>
      <ChangesReviewIcon size={16} />
    </IconButton>
  )
}
