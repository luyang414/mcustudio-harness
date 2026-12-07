'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

function normalize(text) {
  return text.replace(/\r\n?/g, '\n')
}

// The Host loads a single entry and a virtual read-only data directory.
function bundleQuery() {
  const imports = ['../clock-resolve.cjs', './calculations/tim.cjs', './calculations/adc.cjs']
  let bundled = normalize(fs.readFileSync(path.join(__dirname, 'query.cjs'), 'utf8'))
  for (const request of imports) {
    const marker = `require('${request}')`
    assert.ok(bundled.includes(marker), `query runtime does not reference ${request}`)
    const source = normalize(fs.readFileSync(path.resolve(__dirname, request), 'utf8'))
    const exportMarker = 'module.exports = '
    const exportIndex = source.lastIndexOf(exportMarker)
    assert.ok(exportIndex > 0, `missing exports in ${request}`)
    const body = source.slice(0, exportIndex)
    const result = source.slice(exportIndex + exportMarker.length)
    bundled = bundled.replace(marker, () => `(() => {\n${body}return ${result}\n})()`)
  }
  return bundled
}

module.exports = { bundleQuery }
