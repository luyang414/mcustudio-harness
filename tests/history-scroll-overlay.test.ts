import { expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
// @ts-expect-error Build overlays are plain JavaScript.
import { localHistoryScrollSource } from '../vendor/dsh-frontend/history-scroll.mjs'

const source = 'vendor/dsh-frontend/source/packages/client/ui-chat/src/client/chat/use-chat-scroll.ts'

it('loads older history when the reader scrolls near the transcript top', () => {
  const overlaid = localHistoryScrollSource(readFileSync(source, 'utf8'))
  expect(overlaid).toContain('const EARLIER_LOAD_DISTANCE = 160')
  expect(overlaid).toContain('event.movedByReader && event.metrics.top <= EARLIER_LOAD_DISTANCE')
  expect(overlaid).toContain('current.hasMore && !current.loadingOlder) navigation.loadEarlier()')
  expect(overlaid).toContain('if (!content.current.opened || viewport.preserving || !hasMore || loadingOlder) return')
  expect(overlaid).toContain('scroller.scrollTop > EARLIER_LOAD_DISTANCE')
  expect(overlaid).toContain('reading.onScroll(event)')
})

it('fails loudly when upstream changes the scroll handler', () => {
  expect(() => localHistoryScrollSource('changed upstream')).toThrow('no longer matches')
})
