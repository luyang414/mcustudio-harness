import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  Badge, Button, Disclosure, EmptyState, Field, IconButton, Select, StatusPage, TabBar, TextArea, TextInput,
} from '../src/ui'

describe('ui primitives', () => {
  it('Button defaults to type=button and renders children', () => {
    const html = renderToStaticMarkup(<Button variant="primary">保存</Button>)
    expect(html).toContain('<button')
    expect(html).toContain('type="button"')
    expect(html).toContain('保存')
  })

  it('Button passes disabled through', () => {
    expect(renderToStaticMarkup(<Button disabled>停止</Button>)).toContain('disabled')
  })

  it('IconButton renders its accessible name', () => {
    expect(renderToStaticMarkup(<IconButton aria-label="关闭">×</IconButton>)).toContain('aria-label="关闭"')
  })

  it('Badge renders its text', () => {
    expect(renderToStaticMarkup(<Badge tone="success">已核对</Badge>)).toContain('已核对')
  })

  it('TabBar exposes tablist, tabs, and selected state', () => {
    const html = renderToStaticMarkup(
      <TabBar
        ariaLabel="硬件"
        value="pins"
        onChange={() => undefined}
        items={[{ id: 'pins', label: '引脚' }, { id: 'clock', label: '时钟' }]}
      />,
    )
    expect(html).toContain('role="tablist"')
    expect(html).toContain('aria-label="硬件"')
    expect(html).toContain('role="tab"')
    expect(html).toContain('aria-selected="true"')
  })

  it('Field renders label, hint, error, and the control', () => {
    const html = renderToStaticMarkup(
      <Field label="工程名称" htmlFor="name" hint="用于目录名" error="必填">
        <TextInput id="name" defaultValue="" />
      </Field>,
    )
    expect(html).toContain('工程名称')
    expect(html).toContain('用于目录名')
    expect(html).toContain('role="alert"')
    expect(html).toContain('<input')
  })

  it('renders textarea and select controls', () => {
    expect(renderToStaticMarkup(<TextArea defaultValue="x" />)).toContain('<textarea')
    expect(renderToStaticMarkup(
      <Select defaultValue="a"><option value="a">A</option></Select>,
    )).toContain('<select')
  })

  it('StatusPage renders a primary and secondary action', () => {
    const html = renderToStaticMarkup(
      <StatusPage
        kind="error"
        title="读取失败"
        description="请重试"
        action={{ label: '重新读取', onClick: () => undefined }}
        secondaryAction={{ label: '打开知识库', onClick: () => undefined }}
      />,
    )
    expect(html).toContain('data-status="error"')
    expect(html).toContain('重新读取')
    expect(html).toContain('打开知识库')
  })

  it('EmptyState renders an empty status page', () => {
    const html = renderToStaticMarkup(<EmptyState title="暂无数据" />)
    expect(html).toContain('data-status="empty"')
    expect(html).toContain('暂无数据')
  })

  it('TabBar can wire tab ids and aria-controls to a tabpanel', () => {
    const html = renderToStaticMarkup(
      <TabBar
        ariaLabel="硬件"
        value="pins"
        onChange={() => undefined}
        tabIdPrefix="hardware-tab-"
        panelIdPrefix="hardware-panel-"
        items={[{ id: 'pins', label: '引脚' }]}
      />,
    )
    expect(html).toContain('id="hardware-tab-pins"')
    expect(html).toContain('aria-controls="hardware-panel-pins"')
  })

  it('StatusPage renders extra children and exposes loading/error roles', () => {
    const loading = renderToStaticMarkup(
      <StatusPage kind="loading" title="正在读取" description="读取中"><ul><li>g1</li></ul></StatusPage>,
    )
    expect(loading).toContain('role="status"')
    expect(loading).toContain('g1')
    const error = renderToStaticMarkup(<StatusPage kind="error" title="失败" description="出错了" />)
    expect(error).toContain('role="alert"')
  })

  it('Disclosure renders a details/summary', () => {
    const html = renderToStaticMarkup(<Disclosure summary="证据">正文</Disclosure>)
    expect(html).toContain('<details')
    expect(html).toContain('<summary')
    expect(html).toContain('证据')
    expect(html).toContain('正文')
  })
})
