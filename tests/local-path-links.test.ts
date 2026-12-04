import { describe, expect, it } from 'vitest'
import { compactFileLinkLabel, parseFileLink, recoverLocalLinks, singleLocalPath, splitLocalPathText } from '../vendor/dsh-frontend/source/packages/client/ui-primitives/src/markdown/file-link.ts'

describe('splitLocalPathText', () => {
  it('finds an absolute Windows path among CJK prose and punctuation', () => {
    expect(splitLocalPathText(`见 ${String.raw`D:\Project\100\需求功能清单.md`}。`)).toEqual([
      { kind: 'text', value: '见 ' },
      { kind: 'path', value: String.raw`D:\Project\100\需求功能清单.md` },
      { kind: 'text', value: '。' },
    ])
  })

  it('keeps a line suffix and accepts forward-slash Windows paths', () => {
    expect(splitLocalPathText(`运行 ${String.raw`D:/Project/src/main.ts:42`} 查看`)).toEqual([
      { kind: 'text', value: '运行 ' },
      { kind: 'path', value: String.raw`D:/Project/src/main.ts:42` },
      { kind: 'text', value: ' 查看' },
    ])
  })

  it('keeps hyphens in build artifact paths', () => {
    expect(splitLocalPathText(String.raw`D:\Project\111111\MDK-ARM\111111.uvprojx`)).toEqual([
      { kind: 'path', value: String.raw`D:\Project\111111\MDK-ARM\111111.uvprojx` },
    ])
  })

  it('finds rooted and workspace-relative paths', () => {
    expect(splitLocalPathText('见 /home/user/docs/product.md 和 src/中文/文件.md')).toEqual([
      { kind: 'text', value: '见 ' },
      { kind: 'path', value: '/home/user/docs/product.md' },
      { kind: 'text', value: ' 和 ' },
      { kind: 'path', value: 'src/中文/文件.md' },
    ])
  })

  it('leaves plain filenames, URLs, and CJK prose without a separator alone', () => {
    expect(splitLocalPathText('README.md Node.js https://example.com/a/b.md 中文docs/product.md')).toEqual([
      { kind: 'text', value: 'README.md Node.js https://example.com/a/b.md 中文docs/product.md' },
    ])
  })

  it('trims a sentence period after a path', () => {
    expect(splitLocalPathText(String.raw`D:\docs\a.md. 结束`)).toEqual([
      { kind: 'path', value: String.raw`D:\docs\a.md` },
      { kind: 'text', value: '. 结束' },
    ])
  })

  it('accepts only a standalone path token as inline code', () => {
    expect(singleLocalPath(String.raw`D:\docs\a.md`)).toBe(String.raw`D:\docs\a.md`)
    expect(singleLocalPath('docs/a.md:12')).toBe('docs/a.md:12')
    expect(singleLocalPath('run docs/a.md')).toBeUndefined()
    expect(singleLocalPath('README.md')).toBeUndefined()
  })
})

describe('recoverLocalLinks', () => {
  it('turns bare path text into file-link nodes', () => {
    const root = {
      type: 'root',
      children: [{
        type: 'paragraph',
        children: [{ type: 'text', value: String.raw`见 D:\Project\100\需求功能清单.md。` }],
      }],
    } as never
    const paragraph = (recoverLocalLinks(root) as unknown as {
      children: Array<{ children: Array<{ type: string; value?: string; url?: string }> }>
    }).children[0]
    expect(paragraph?.children).toMatchObject([
      { type: 'text', value: '见 ' },
      { type: 'link', url: String.raw`D:\Project\100\需求功能清单.md`, children: [{ type: 'text', value: String.raw`D:\Project\100\需求功能清单.md` }] },
      { type: 'text', value: '。' },
    ])
  })

  it('does not rescan text inside an existing link label', () => {
    const root = {
      type: 'root',
      children: [{
        type: 'paragraph',
        children: [{
          type: 'link',
          url: 'https://example.com',
          children: [{ type: 'text', value: String.raw`C:\docs\a.md` }],
        }],
      }],
    } as never
    const paragraph = (recoverLocalLinks(root) as unknown as {
      children: Array<{ children: Array<{ type: string; children?: Array<{ type: string; value?: string }> }> }>
    }).children[0]
    expect(paragraph?.children[0]).toMatchObject({
      type: 'link',
      children: [{ type: 'text', value: String.raw`C:\docs\a.md` }],
    })
  })
})

describe('compactFileLinkLabel', () => {
  it.each([
    [String.raw`D:\Project\Core\system_py32f072e.c`, ':148-150', 'system_py32f072e.c:148-150', 148],
    ['drivers/hal/clock.c', ':469', 'clock.c:469', 469],
    ['/project/docs/setup.md', '#L12-L14', 'setup.md#L12-L14', 12],
  ])('shortens %s without losing the navigation destination', (path, suffix, label, line) => {
    const destination = `${path}${suffix}`
    const file = parseFileLink(destination)!
    expect(compactFileLinkLabel(destination, file.path)).toBe(label)
    expect(file).toEqual({ path, line })
  })

  it('keeps custom link text and shortens a path label with either separator', () => {
    const path = 'D:/Project/Core/clock.c'
    expect(compactFileLinkLabel('时钟初始化', path)).toBe('时钟初始化')
    expect(compactFileLinkLabel('clock.c', path)).toBe('clock.c')
    expect(compactFileLinkLabel(String.raw`D:\Project\Core\clock.c:12`, path)).toBe('clock.c:12')
    expect(compactFileLinkLabel(`${path} 示例`, path)).toBe(`${path} 示例`)
  })
})
