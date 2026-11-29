import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { HardwareStateView } from '../src/mcu/HardwareStateView'

describe('HardwareStateView', () => {
  it('renders loading as a status', () => {
    const html = renderToStaticMarkup(<HardwareStateView state="loading" />)
    expect(html).toContain('正在读取知识包')
    expect(html).toContain('role="status"')
  })

  it('renders an error with gaps and retry', () => {
    const html = renderToStaticMarkup(
      <HardwareStateView state="health" gaps={['clock missing', 'pins invalid']} onRetry={() => {}} />,
    )
    expect(html).toContain('知识包体检失败')
    expect(html).toContain('clock missing')
    expect(html).toContain('pins invalid')
    expect(html).toContain('重新读取')
    expect(html).toContain('role="alert"')
  })

  it('uses a custom stale message', () => {
    const html = renderToStaticMarkup(<HardwareStateView state="stale" message="绑定已切换" />)
    expect(html).toContain('绑定已切换')
    expect(html).not.toContain('Host 已变化')
  })
})
