const app = document.querySelector('#app')
const state = { review: undefined, tab: 'overview', pinQuery: '', pinSelection: '', error: undefined, record: undefined, status: '', reviewer: '', note: '' }
let batchRequest = 0

function resetReview() {
  state.review = undefined
  state.error = undefined
  state.record = undefined
  state.status = ''
  state.reviewer = ''
  state.note = ''
  state.tab = 'overview'
  state.pinQuery = ''
  state.pinSelection = ''
}

function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs ?? {})) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = value
    else if (key === 'onClick') node.addEventListener('click', value)
    else if (key === 'onInput') node.addEventListener('input', value)
    else if (key === 'onChange') node.addEventListener('change', value)
    else if (key === 'value') node.value = value
    else if (key === 'checked') node.checked = Boolean(value)
    else if (key === 'disabled') node.disabled = Boolean(value)
    else node.setAttribute(key, value)
  }
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue
    node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  }
  return node
}

function fieldValue(value) {
  if (value === undefined || value === null || value === '') return '—'
  return String(value)
}

function refText(ref) {
  const source = ref.sourceId ?? ref.source_id ?? '?'
  const location = [
    ref.page === undefined ? undefined : `第 ${ref.page} 页`,
    ref.path ?? ref.sdk_path,
    ref.line === undefined ? undefined : `第 ${ref.line} 行`,
    ref.locator,
  ].filter(Boolean).join(' · ')
  return `${source}${location ? ` · ${location}` : ''}${ref.match ? `\n${ref.match}` : ''}`
}

function evidence(refs) {
  if (!Array.isArray(refs) || refs.length === 0) return h('span', { class: 'muted' }, '无定位')
  return h('details', { class: 'evidence' },
    h('summary', {}, `依据 ${refs.length}`),
    ...refs.map(ref => h('pre', {}, refText(ref))),
  )
}

function sourceKind(kind) {
  return ({ datasheet: '数据手册', reference: '参考手册', sdk: 'SDK', netlist: '板卡网表' })[kind] ?? kind
}

function status(message) {
  state.status = message
  render()
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

function batchDigestFromHash() {
  const hash = window.location.hash
  if (!hash.startsWith('#candidate-review')) return undefined
  const query = hash.split('?', 2)[1] ?? ''
  return new URLSearchParams(query).get('batch') ?? undefined
}

async function verifyReview(document, expectedBatch) {
  if (document?.format !== 'mcu-vendor-review/1' || typeof document.reviewDigest !== 'string'
    || !/^[a-f0-9]{64}$/.test(document.reviewDigest) || document.payload === undefined) {
    throw new Error('review.json 格式无效')
  }
  const actual = await sha256Hex(JSON.stringify(document.payload))
  if (actual !== document.reviewDigest) throw new Error('复核摘要与当前内容不一致，请重新选择 review.json')
  if (expectedBatch !== undefined && expectedBatch !== document.reviewDigest) {
    throw new Error('当前链接与文件记录的复核摘要不一致')
  }
  return document
}

async function loadBatch() {
  const digest = batchDigestFromHash()
  const request = ++batchRequest
  resetReview()
  render()
  if (digest === undefined) return
  try {
    const response = await fetch(`/candidate-reviews/${digest}.json`, { cache: 'no-store' })
    if (!response.ok) throw new Error(`批次读取失败：HTTP ${response.status}`)
    const review = await verifyReview(JSON.parse(await response.text()), digest)
    if (request !== batchRequest) return
    state.review = review
  } catch (error) {
    if (request !== batchRequest) return
    state.error = error instanceof Error ? error.message : String(error)
  }
  render()
}

function toolHeader() {
  return h('header', { class: 'bar' },
    h('b', {}, '候选批次复核'),
    h('span', { class: 'muted' }, '只读取本次 review.json；确认或修正 JSON 会复制到剪贴板'),
    h('label', { class: 'file' }, '选择 review.json',
      h('input', { type: 'file', accept: '.json,application/json', onChange: async event => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file === undefined) return
        const request = ++batchRequest
        try {
          const review = await verifyReview(JSON.parse(await file.text()), undefined)
          if (request !== batchRequest) return
          resetReview()
          state.review = review
        } catch (error) {
          if (request !== batchRequest) return
          resetReview()
          state.error = error instanceof Error ? error.message : String(error)
        }
        render()
      } }),
    ),
  )
}

function tabs() {
  const payload = state.review?.payload
  const names = [['overview', '概览'], ['products', '芯片信息'], ['pins', '引脚'], ['clock', '时钟']]
  return h('nav', { class: 'tabs', 'aria-label': '复核视图' },
    ...names.filter(([id]) => id !== 'products' || payload?.inventory !== undefined)
      .map(([id, label]) => h('button', {
        'aria-pressed': state.tab === id ? 'true' : 'false',
        onClick: () => { state.tab = id; render() },
      }, label)),
  )
}

function overview(payload) {
  return h('section', { class: 'panel' },
    h('h2', {}, '本次批次'),
    h('div', { class: 'grid' },
      h('div', { class: 'card' }, h('b', {}, '料号 / 封装'), h('p', {}, `${payload.target.part} / ${payload.target.package}`),
        h('p', { class: 'muted' }, `任务：${payload.task.id} · ${payload.task.instance}${payload.task.purpose ? ` · ${payload.task.purpose}` : ''}`)),
      h('div', { class: 'card' }, h('b', {}, '候选包'), payload.candidate
        ? h('div', {}, h('p', {}, `${payload.candidate.skillId}@${payload.candidate.version}`),
          h('p', { class: 'muted' }, h('code', { class: 'digest' }, payload.candidate.contentFingerprint)))
        : h('p', { class: 'muted' }, '转换未完成')),
      h('div', { class: 'card' }, h('b', {}, '来源版本'), h('ul', { class: 'list' },
        ...payload.sources.map(source => h('li', {}, `${sourceKind(source.kind)} V${source.version} · `,
          h('code', { class: 'digest' }, source.digest))))),
      h('div', { class: 'card' }, h('b', {}, '摘要'), h('p', {}, '批次 ', h('code', { class: 'digest' }, state.review.reviewDigest)),
        h('p', { class: 'muted' }, '请求 ', h('code', { class: 'digest' }, payload.requestDigest)),
        h('p', { class: 'muted' }, '结果 ', h('code', { class: 'digest' }, payload.resultDigest))),
    ),
    payload.issues.length > 0 ? h('div', { class: 'alert' }, h('b', {}, '待处理项'), h('ul', { class: 'list' },
      ...payload.issues.map(issue => h('li', {}, issue)))) : h('p', { class: 'muted' }, '自动校验未报告待处理项。'),
    h('h2', {}, 'SDK 依据'),
    h('h3', {}, '初始化'), ...payload.sdk.initialization.map(ref => evidence([ref])),
    h('h3', {}, '参数'), ...payload.sdk.parameters.map(ref => evidence([ref])),
  )
}

function products(payload) {
  const inventory = payload.inventory
  if (inventory === undefined) return h('p', { class: 'muted' }, '本次批次没有芯片信息整表。')
  const fieldNames = []
  for (const product of inventory.products) for (const field of product.fields) if (!fieldNames.includes(field.field)) fieldNames.push(field.field)
  return h('section', { class: 'panel' },
    h('h2', {}, `芯片信息表 · ${inventory.products.length} 个料号`),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, '规格'), ...inventory.products.map(product => h('th', {}, product.part, h('div', { class: 'muted' }, product.package))))),
      h('tbody', {}, ...fieldNames.map(name => h('tr', {}, h('th', {}, name),
        ...inventory.products.map(product => {
          const field = product.fields.find(candidate => candidate.field === name)
          return h('td', {}, field ? [fieldValue(field.value), evidence(field.evidence)] : '—')
        })))))));
}

function pinTable(pins, label) {
  const query = state.pinQuery.trim().toLowerCase()
  const filtered = pins.filter(pin => {
    if (query === '') return true
    return [pin.number, pin.name, pin.pad, pin.kind, pin.additional, pin.note,
      ...(pin.routes ?? []).flatMap(route => [route.instance, route.signal, route.af, route.value])]
      .some(value => String(value ?? '').toLowerCase().includes(query))
  })
  return h('div', { class: 'panel' },
    h('h2', {}, `封装引脚 · ${filtered.length}/${pins.length} · ${label}`),
    h('div', { class: 'pin-toolbar' },
      h('input', { type: 'search', placeholder: '脚号、焊盘、外设或信号', value: state.pinQuery,
        onInput: event => { state.pinQuery = event.currentTarget.value; render() } }),
    ),
    h('div', { class: 'table-wrap' }, h('table', { class: 'pins-table' },
      h('thead', {}, h('tr', {}, h('th', {}, '脚号'), h('th', {}, '引脚'), h('th', {}, '复用功能'), h('th', {}, '附加功能'), h('th', {}, '依据'))),
      h('tbody', {}, ...filtered.map(pin => h('tr', {},
        h('th', {}, fieldValue(pin.number)),
        h('td', {}, fieldValue(pin.pad ?? pin.name), h('div', { class: 'muted' }, fieldValue(pin.kind))),
        h('td', {}, (pin.routes ?? []).length === 0 ? '—' : (pin.routes ?? []).map(route =>
          h('span', { class: 'tag' }, `${route.signal}${route.af === undefined ? '' : ` AF${route.af}`}${route.value ? ` · ${route.value}` : ''}`))),
        h('td', {}, fieldValue(pin.additional), pin.note ? h('div', { class: 'muted' }, pin.note) : undefined),
        h('td', {}, evidence(pin.evidence ?? [])),
      ))))));
}

function pins(payload) {
  const inventory = payload.inventory
  if (inventory === undefined) {
    return pinTable(payload.pins.map(pin => ({
      number: pin.number, name: pin.pad, pad: pin.pad, kind: pin.signal,
      routes: [{ instance: payload.task.instance, signal: pin.signal, af: pin.af, value: pin.value }],
      evidence: [...pin.pinEvidence, ...pin.routeEvidence],
    })), `${payload.target.part} · ${payload.target.package}`)
  }
  const options = [
    { value: 'target', label: `${payload.target.part} · ${payload.target.package}`, pins: inventory.pins },
    ...(inventory.pinouts ?? []).map((pinout, index) => ({
      value: String(index), label: `${pinout.parts.join(' / ')} · ${pinout.package}`, pins: pinout.pins,
    })),
  ]
  const selected = options.find(option => option.value === state.pinSelection) ?? options[0]
  return h('section', { class: 'panel' },
    h('div', { class: 'pin-toolbar' },
      h('label', {}, '料号', h('select', { value: selected.value, onChange: event => {
        state.pinSelection = event.currentTarget.value
        state.pinQuery = ''
        render()
      } }, ...options.map(option => h('option', { value: option.value, selected: option.value === selected.value }, option.label)))),
    ),
    pinTable(selected.pins, selected.label),
  )
}

function clock(payload) {
  const clock = payload.clock
  return h('section', { class: 'panel' },
    h('h2', {}, '时钟路径'),
    h('ol', { class: 'list' }, ...clock.path.map(node => h('li', {},
      h('b', {}, node.label ?? node.id), h('code', {}, ` ${node.id}`),
      node.field ? h('div', { class: 'muted' }, node.field) : undefined,
      node.options?.length ? h('div', { class: 'tag' }, node.options.map(option => option.label ?? option.value).join(' / ')) : undefined,
    ))),
    h('h2', {}, `时钟来源 ${fieldValue(clock.source)}`), ...clock.sourceEvidence.map(ref => evidence([ref])),
    h('h2', {}, `外设时钟使能 ${fieldValue(clock.enable)}`), clock.halEnable ? h('code', {}, clock.halEnable) : undefined,
    ...clock.enableEvidence.map(ref => evidence([ref])),
    h('h2', {}, 'GPIO 时钟使能'), ...clock.gpioEvidence.map(ref => evidence([ref])),
  )
}

function decision(payload) {
  const reviewer = h('input', {
    placeholder: '维护者', value: state.reviewer,
    onInput: event => { state.reviewer = event.currentTarget.value },
  })
  const note = h('textarea', {
    placeholder: '采信依据或需修正项', value: state.note,
    onInput: event => { state.note = event.currentTarget.value },
  })
  const recordText = state.record?.reviewDigest === state.review.reviewDigest ? JSON.stringify(state.record, null, 2) : ''
  const recordBox = h('textarea', { readOnly: true, rows: 10, value: recordText })
  const canConfirm = Boolean(payload.candidate && payload.issues.length === 0
    && (payload.inventory?.pins?.length || payload.pins.length) && payload.clock.path.length)
  const scope = {
    series: payload.target.series, part: payload.target.part, package: payload.target.package,
    taskId: payload.task.id, instance: payload.task.instance,
    ...(payload.inventory === undefined ? {} : { sections: ['products', 'package-pins', 'peripheral'] }),
  }
  const make = verdict => {
    if (state.reviewer.trim() === '' || state.note.trim() === '') {
      status('请填写维护者和采信依据或需修正项。')
      return undefined
    }
    if (verdict === 'confirmed' && !canConfirm) {
      status('当前批次仍有待处理项或缺少引脚/时钟数据，不能确认。')
      return undefined
    }
    return {
      format: 'mcu-vendor-review-confirmation/1', reviewDigest: state.review.reviewDigest, scope,
      verdict, reviewer: state.reviewer.trim(), reviewedAt: new Date().toISOString(), note: state.note.trim(),
    }
  }
  const show = verdict => {
    const record = make(verdict)
    if (record === undefined) return
    state.record = record
    state.status = '确认 JSON 已生成，可复制回制作会话。'
    render()
  }
  const copy = async () => {
    if (recordText === '') {
      status('先生成确认 JSON。')
      return
    }
    try {
      await navigator.clipboard.writeText(recordText)
      status('确认 JSON 已复制。')
    } catch {
      recordBox.focus()
      recordBox.select()
      status(document.execCommand('copy') ? '确认 JSON 已复制。' : '复制失败，请手动选择文本。')
    }
  }
  return h('section', { class: 'panel' },
    h('h2', {}, '复核意见'),
    h('div', { class: 'form' },
      h('label', {}, '维护者', reviewer),
      h('label', {}, '采信依据或需修正项', note),
      h('div', { class: 'actions' },
        h('button', { disabled: !canConfirm, onClick: () => show('confirmed') }, '复制确认依据'),
        h('button', { onClick: () => show('changes-requested') }, '复制需修正项'),
        h('button', { onClick: () => void copy() }, '复制 JSON'),
      ),
      recordBox,
      state.status ? h('p', { class: 'status', role: 'status' }, state.status) : undefined,
    ),
  )
}

function render() {
  app.replaceChildren()
  app.append(toolHeader())
  if (state.error !== undefined) {
    app.append(h('div', { class: 'alert', role: 'alert' }, state.error))
    return
  }
  if (state.review === undefined) {
    app.append(h('p', { class: 'muted' }, batchDigestFromHash() === undefined
      ? '打开批次链接，或在右上角选择本批次的 review.json。'
      : '正在读取批次…'))
    return
  }
  const payload = state.review.payload
  app.append(h('h1', {}, payload.target.part), h('p', { class: 'muted' }, `${payload.target.package} · ${payload.task.instance} · ${payload.task.id}`))
  app.append(tabs())
  app.append(state.tab === 'products' ? products(payload)
    : state.tab === 'pins' ? pins(payload)
      : state.tab === 'clock' ? clock(payload)
        : overview(payload))
  app.append(decision(payload))
}

window.addEventListener('hashchange', () => { state.tab = 'overview'; void loadBatch() })
render()
void loadBatch()
