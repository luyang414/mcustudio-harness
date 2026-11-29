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
  text = replace(text, `      scroll: (event) => {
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
  return replace(text, `  ])

  const previousView = useRef(transcriptView)`, `  ])

  // A short page can expose the history boundary without any scroll event. Load the next
  // page once the committed layout is measurable so reaching the top stays one gesture.
  // An existing paging anchor owns the position while a jump or history request is in flight.
  useLayoutEffect(() => {
    if (!content.current.opened || viewport.preserving || !hasMore || loadingOlder) return
    const scroller = listRef.current?.closest<HTMLElement>('[data-conversation-scroll]') ?? listRef.current
    if (scroller === null || scroller.scrollTop > EARLIER_LOAD_DISTANCE) return
    navigation.loadEarlier()
  }, [ready, order, firstSeq, hasMore, loadingOlder, navigation, viewport, listRef])

  const previousView = useRef(transcriptView)`)
}
