import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeClipboard } from '../clipboard'

afterEach(() => vi.unstubAllGlobals())

function textarea() {
  return {
    value: '',
    setAttribute: vi.fn(),
    style: {} as Record<string, string>,
    select: vi.fn(),
    remove: vi.fn(),
  }
}

function documentStub(execCommand: (command: string) => boolean) {
  const element = textarea()
  const document = {
    execCommand,
    createElement: vi.fn(() => element),
    body: { appendChild: vi.fn() },
  }
  vi.stubGlobal('document', document)
  return { document, element }
}

describe('clipboard write of the frozen diff', () => {
  it('prefers the async Clipboard API and reports the exact text', async () => {
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    expect(await writeClipboard('--- a/x\n+++ b/x\n')).toBe(true)
    expect(writeText).toHaveBeenCalledWith('--- a/x\n+++ b/x\n')
  })

  it('does not claim success when the write is denied', async () => {
    vi.stubGlobal('navigator', {
      clipboard: { writeText: async () => { throw new Error('denied') } },
    })
    expect(await writeClipboard('frozen')).toBe(false)
  })

  it('falls back to execCommand and cleans up the temporary textarea', async () => {
    const exec = vi.fn(() => true)
    const { document, element } = documentStub(exec)
    vi.stubGlobal('navigator', {})
    expect(await writeClipboard('frozen')).toBe(true)
    expect(element.value).toBe('frozen')
    expect(document.createElement).toHaveBeenCalledWith('textarea')
    expect(document.body.appendChild).toHaveBeenCalledWith(element)
    expect(element.select).toHaveBeenCalled()
    expect(exec).toHaveBeenCalledWith('copy')
    expect(element.remove).toHaveBeenCalled()
  })

  it('returns false when no clipboard mechanism exists', async () => {
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('document', { createElement: vi.fn() })
    expect(await writeClipboard('frozen')).toBe(false)
  })

  it('returns false on a fallback error but still removes the textarea', async () => {
    const { element } = documentStub(() => { throw new Error('no permission') })
    vi.stubGlobal('navigator', {})
    expect(await writeClipboard('frozen')).toBe(false)
    expect(element.remove).toHaveBeenCalled()
  })
})
