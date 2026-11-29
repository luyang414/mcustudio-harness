function replace(text, before, after) {
  if (text.indexOf(before) < 0 || text.indexOf(before) !== text.lastIndexOf(before)) throw new Error(`History scroll overlay no longer matches: ${before}`)
  return text.replace(before, after)
}

/**
 * Load older history when the reader reaches the top, matching continuous upward scrolling.
 * The existing button stays as the keyboard and failure-retry control; paging ownership and
 * anchor preservation still come from `ChatNavigation.loadEarlier`.
 */
export function localHistoryScrollSource(text) {
  text = replace(text, 'interface ChatScrollState extends ChatReadingState {', `/** Distance from the transcript top that starts the next older page. */
const EARLIER_LOAD_DISTANCE = 160

interface ChatScrollState extends ChatReadingState {`)
  return replace(text, `      scroll: (event) => {
        if (!content.current.opened) return
        if (!event.movedByReader && viewport.motion.foldActive()) return
        reading.onScroll(event)
      },`, `      scroll: (event) => {
        if (!content.current.opened) return
        if (!event.movedByReader && viewport.motion.foldActive()) return
        reading.onScroll(event)
        const current = content.current.input
        if (event.movedByReader && event.metrics.top <= EARLIER_LOAD_DISTANCE
          && current.hasMore && !current.loadingOlder) navigation.loadEarlier()
      },`)
}
