import css from './ChatView.module.css'

export function RunningWhaleTail() {
  return (
    <span className={css.runningIcon} aria-hidden="true">
      <svg className={css.runningSpinner} width="100%" height="100%" viewBox="0 0 16 16" fill="none">
        <path d="M8 2a6 6 0 1 1-6 6" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" />
      </svg>
    </span>
  )
}
