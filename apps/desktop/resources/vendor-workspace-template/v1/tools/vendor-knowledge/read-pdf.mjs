import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { extractPdfText, verifySource } from './sources.mjs'

try {
  const { values } = parseArgs({ options: {
    request: { type: 'string' }, 'sources-root': { type: 'string' }, source: { type: 'string' },
    page: { type: 'string' }, find: { type: 'string' }
  } })
  const { request, 'sources-root': root, source: id, page, find } = values
  assert.ok(request && root && id && Boolean(page) !== Boolean(find), '需要 --request、--sources-root、--source，以及 --page 或 --find')
  const source = JSON.parse(readFileSync(request)).sources.find(item => item.id === id)
  assert.ok(source && ['datasheet', 'reference'].includes(source.kind), id + ' 未登记为可读取的 PDF 手册')
  const { bytes } = verifySource(root, source)
  if (page) {
    assert.ok(/^[1-9][0-9]*$/.test(page), 'PDF 页序号从 1 开始')
    process.stdout.write(extractPdfText(bytes, [Number(page)]).pages[page])
  } else {
    const found = []
    for (const [page, text] of Object.entries(extractPdfText(bytes).pages)) {
      for (const line of text.split('\n')) {
        if (line.includes(find)) found.push({ page: Number(page), line: line.trim() })
      }
    }
    console.log(JSON.stringify({ sourceId: id, matches: found }, null, 2))
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
