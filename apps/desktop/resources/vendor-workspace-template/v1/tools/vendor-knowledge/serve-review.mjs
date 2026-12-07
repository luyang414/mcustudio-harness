#!/usr/bin/env node
import { createServer } from 'node:http'
import { readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const here = fileURLToPath(new URL('.', import.meta.url))
const defaultViewerRoot = resolve(here, '..', '..', 'viewer')

function send(res, status, type, body, method) {
  res.statusCode = status
  res.setHeader('Content-Type', type)
  res.setHeader('Cache-Control', 'no-store')
  if (method !== 'HEAD') res.end(body)
  else res.end()
}

function file(res, path, type, method) {
  try {
    const stat = statSync(path)
    if (!stat.isFile()) return send(res, 404, 'text/plain; charset=utf-8', 'Not found', method)
    send(res, 200, type, readFileSync(path), method)
  } catch {
    send(res, 404, 'text/plain; charset=utf-8', 'Not found', method)
  }
}

/** Serve the candidate-review page and staged batch JSON without an external viewer checkout. */
export function createReviewServer({ viewerRoot = defaultViewerRoot, reviewRoot = join(viewerRoot, 'candidate-reviews') } = {}) {
  return createServer((req, res) => {
    const method = req.method ?? 'GET'
    if (method !== 'GET' && method !== 'HEAD') return send(res, 405, 'text/plain; charset=utf-8', 'Method not allowed', method)
    let pathname
    try {
      pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname)
    } catch {
      return send(res, 400, 'text/plain; charset=utf-8', 'Bad request', method)
    }
    if (pathname === '/' || pathname === '/index.html') return file(res, join(viewerRoot, 'index.html'), 'text/html; charset=utf-8', method)
    if (pathname === '/app.js') return file(res, join(viewerRoot, 'app.js'), 'text/javascript; charset=utf-8', method)
    if (pathname === '/styles.css') return file(res, join(viewerRoot, 'styles.css'), 'text/css; charset=utf-8', method)
    const batch = /^\/candidate-reviews\/([a-f0-9]{64})\.json$/u.exec(pathname)
    if (batch !== null) return file(res, join(reviewRoot, batch[1] + '.json'), 'application/json; charset=utf-8', method)
    send(res, 404, 'text/plain; charset=utf-8', 'Not found', method)
  })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: {
      port: { type: 'string', default: '5173' },
      'viewer-root': { type: 'string' },
      'review-root': { type: 'string' },
    } })
    assertPort(values.port)
    const viewerRoot = values['viewer-root'] ? resolve(values['viewer-root']) : defaultViewerRoot
    const reviewRoot = values['review-root'] ? resolve(values['review-root']) : join(viewerRoot, 'candidate-reviews')
    const server = createReviewServer({ viewerRoot, reviewRoot })
    server.on('error', error => {
      console.error(error.code === 'EADDRINUSE' ? `端口 ${values.port} 已被占用` : error.message)
      process.exitCode = 1
    })
    server.listen(Number(values.port), '127.0.0.1', () => {
      console.log(`复核页: http://127.0.0.1:${values.port}/#candidate-review`)
      console.log(`批次目录: ${reviewRoot}`)
    })
    process.once('SIGINT', () => server.close(() => process.exit(0)))
    process.once('SIGTERM', () => server.close(() => process.exit(0)))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

function assertPort(value) {
  if (!/^[1-9][0-9]{0,4}$/u.test(value) || Number(value) > 65535) throw new Error('port 无效')
}
