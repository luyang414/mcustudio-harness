import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ProjectPanelView } from '../src/mcu/ProjectWorkspaceView'

describe('ProjectPanelView', () => {
  it('renders one project tab with an engineering/hardware switch and no enlarge control', () => {
    const html = renderToStaticMarkup(<ProjectPanelView />)
    expect(html).toContain('aria-label="项目"')
    expect(html).toContain('工程')
    expect(html).toContain('硬件')
    expect(html).not.toContain('放大')
    expect(html).not.toContain('收窄')
  })
})
