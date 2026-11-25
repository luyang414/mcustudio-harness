export interface HomeOperationView {
  readonly operationId: string
  readonly shortId: string
  readonly phase: string
  readonly lifecycleLabel?: string
  readonly outcomeLabel?: string
  readonly configLabel?: string
  readonly updatedAt?: string
  readonly hexAvailable?: boolean
}

export interface HomeProjectView {
  readonly root: string
  readonly operations: readonly HomeOperationView[]
}

export interface HomeViewModel {
  readonly generatedAt: string
  readonly projects: readonly HomeProjectView[]
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, character => ESCAPES[character] ?? character)
}

function renderPending(operations: readonly HomeOperationView[]): string {
  if (operations.length === 0) return '<p class="empty">没有未完成的操作</p>'
  const rows = operations.map(operation => [
    '<li>',
    `<code>${escapeHtml(operation.operationId)}</code>`,
    `<span class="phase">${escapeHtml(operation.phase)}</span>`,
    operation.updatedAt === undefined ? '' : `<time>${escapeHtml(operation.updatedAt)}</time>`,
    '</li>',
  ].join(''))
  return `<ul>${rows.join('')}</ul>`
}

/**
 * 首页是应用级只读视图：列出最近工程与未完成操作，
 * 便于关闭最后一个工程窗后核对进度。纯字符串渲染，不发起任何 IPC。
 */
export function renderHomeHtml(model: HomeViewModel): string {
  const projects = model.projects.length === 0
    ? '<p class="empty">还没有登记过的工程</p>'
    : model.projects.map(project => [
      '<section>',
      `<h2>${escapeHtml(project.root)}</h2>`,
      '<h3>未完成</h3>',
      renderPending(project.operations),
      '</section>',
    ].join('')).join('')

  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">',
    '<title>任务主页 · McuStudio Harness</title>',
    '<style>',
    ':root{color-scheme:light dark}body{font:14px/1.6 "Segoe UI","Microsoft YaHei",sans-serif;margin:0;padding:32px 40px;background:#f6f7f9;color:#1d2129}',
    'h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:24px 0 8px;word-break:break-all}h3{font-size:12px;margin:12px 0 4px;color:#5c6370}',
    'p.meta{margin:0 0 24px;color:#5c6370;font-size:12px}.empty{color:#5c6370}.error{color:#b3261e}',
    'section{border-top:1px solid #dcdfe6;padding-top:4px}ul{list-style:none;margin:0;padding:0}',
    'li{display:flex;gap:12px;align-items:baseline;padding:6px 0;border-bottom:1px solid #eceff3}',
    'code{font-family:Consolas,monospace;font-size:12px}.phase{color:#0b6bcb}.outcome{color:#1d2129}.config{color:#5c6370;font-size:12px}',
    '.hex{color:#0f7b3f;font-size:12px;border:1px solid #0f7b3f;border-radius:4px;padding:0 4px}time{color:#5c6370;font-size:12px;margin-left:auto}',
    '@media (prefers-color-scheme:dark){body{background:#14161a;color:#e6e8eb}section{border-color:#2b2f36}li{border-color:#22262c}p.meta,.empty,time,h3,.config{color:#9aa3ad}.outcome{color:#e6e8eb}}',
    '</style></head><body>',
    '<h1>任务主页</h1>',
    `<p class="meta">最近工程与未完成操作 · ${escapeHtml(model.generatedAt)}</p>`,
    projects,
    '</body></html>',
  ].join('')
}
