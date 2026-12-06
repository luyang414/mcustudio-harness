import type { DesktopView } from '@mcustudio/desktop-protocol'
import { expect, it } from 'vitest'
import { createSessionNotices } from '../src/adapters/desktop-client/session-notices'

class TestElement extends EventTarget {
  readonly children: TestElement[] = []
  readonly dataset: Record<string, string> = {}
  readonly attributes = new Map<string, string>()
  readonly style = { cssText: '' }
  textContent = ''
  parent?: TestElement

  setAttribute(name: string, value: string): void { this.attributes.set(name, value) }

  append(...children: TestElement[]): void {
    for (const child of children) child.parent = this
    this.children.push(...children)
  }

  remove(): void {
    const siblings = this.parent?.children
    if (siblings !== undefined) siblings.splice(siblings.indexOf(this), 1)
    delete this.parent
  }
}

it('shows live snapshot marker failures once per turn and removes the banner when the session changes', () => {
  const body = new TestElement()
  const update = createSessionNotices({ body, createElement: () => new TestElement() } as unknown as Document)
  const view = (turn: string | undefined, sessionId = 'a') => ({ connection: 'connected', hostInstanceId: 'host',
    snapshot: { coding: { workspaceId: 'work', sessionId, turnChangesMarkerFailed: turn } },
  }) as DesktopView
  update(view('turn-1'))
  const notice = body.children[0]!
  expect(notice.attributes.get('role')).toBe('status')
  expect(notice.dataset).toHaveProperty('turnChangesNotice')
  expect(notice.children[0]?.textContent).toContain('改动快照保存失败')
  update(view('turn-1'))
  expect(body.children).toEqual([notice])
  notice.children[1]?.dispatchEvent(new Event('click'))
  update(view('turn-1'))
  expect(body.children).toHaveLength(0)
  update(view('turn-2'))
  expect(body.children).toHaveLength(1)
  update(view(undefined, 'b'))
  expect(body.children).toHaveLength(0)
})
