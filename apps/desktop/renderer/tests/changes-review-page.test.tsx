import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { SessionChanges } from '../src/mcu/ChangesReviewPage'

const open = () => undefined
const entry = { seq: 1, summary: { turn: 1, cwd: 'workspace', files: [], total: 1, added: 1, deleted: 0 } }

it('distinguishes a disconnected list, empty history and unavailable snapshots', () => {
  expect(renderToStaticMarkup(<SessionChanges list={undefined} open={open} />)).toContain('暂时无法读取会话改动')
  expect(renderToStaticMarkup(<SessionChanges list={{ entries: [], hasUnavailable: false, truncated: false }} open={open} />))
    .toContain('本会话还没有已记录的改动')
  expect(renderToStaticMarkup(<SessionChanges list={{ entries: [], hasUnavailable: true, truncated: false }} open={open} />))
    .toContain('本会话的历史快照不可用')
})

it('keeps available turns visible and reports omitted and unavailable records separately', () => {
  const page = renderToStaticMarkup(<SessionChanges list={{ entries: [entry], hasUnavailable: true, truncated: true }} open={open} />)
  expect(page).toContain('部分历史快照不可用')
  expect(page).toContain('列表只显示最近的部分轮次')
  expect(page).toContain('第 1 轮改动')
})
