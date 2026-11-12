import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DiffBlock } from '../DiffBlock'
import { parseFrozenDiff, rowsToFrozenText } from '../diff-rows'

const LONG_LINE = `+  ${'x'.repeat(400)};`

function longDiff(): string {
  const lines = ['--- a/src/main.c', '+++ b/src/main.c', '@@ -1,20 +1,20 @@', LONG_LINE]
  for (let index = 0; index < 18; index += 1) lines.push(`  context line ${index}`)
  lines.push('')
  return lines.join('\n')
}

function render(diff: string, maxLines = 16, diffHash?: string): string {
  return renderToStaticMarkup(createElement(DiffBlock, { diff, maxLines, diffHash }))
}

describe('DiffBlock renders the frozen diff verbatim', () => {
  it('keeps container flags for horizontal scrolling and copy controls', () => {
    const html = render(longDiff(), 16, 'sha256-abc')
    expect(html).toContain('data-diff=""')
    expect(html).toContain('data-code-wrap="false"')
    expect(html).toContain('data-diff-body=""')
    expect(html).toContain('data-diff-copy=""')
    expect(html).toContain('data-diff-wrap=""')
    expect(html).toContain('data-frozen-hash="sha256-abc"')
    expect(html).toContain('sha256-abc')
  })

  it('does not truncate or wrap a long frozen line', () => {
    const html = render(longDiff())
    expect(html).toContain(LONG_LINE)
  })

  it('shows every visible frozen line with its original marker', () => {
    const diff = longDiff()
    const html = render(diff, 100)
    for (const row of parseFrozenDiff(diff).rows) expect(html).toContain(row.text)
    expect(rowsToFrozenText(parseFrozenDiff(diff))).toBe(diff)
  })

  it('folds the middle and offers an accessible expand control', () => {
    const html = render(longDiff(), 8)
    expect(html).toContain('data-fold-toggle=""')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('展开中间')
    expect(html).not.toContain('context line 9')
    expect(html).toContain('context line 17')
  })

  it('does not show a fold control when all lines fit', () => {
    const html = render(longDiff(), 100)
    expect(html).not.toContain('data-fold-toggle')
  })

  it('renders nothing for an empty frozen diff', () => {
    expect(render('')).toBe('')
  })

  it('labels additions and deletions with data-diff-kind', () => {
    const html = render('--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n')
    expect(html).toContain('data-diff-kind="del"')
    expect(html).toContain('data-diff-kind="add"')
  })
})
