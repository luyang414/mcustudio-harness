/** Local Markdown destinations accepted by the file-preview callback. */
import type { Link, Root, RootContent } from 'mdast'

/**
 * Recognize a relative, rooted, or absolute Windows path before URL parsing.
 * @param value - A decoded or URI-normalized destination.
 * @returns Whether a filesystem prefix makes the destination unambiguous.
 */
export function isExplicitFilePath(value: string): boolean {
  return /^(?:[\\/]|\.{1,2}[\\/]|[a-z]:[\\/])/i.test(value)
}

/** One path segment: no separators, URL punctuation, control characters, or CJK sentence punctuation. */
const PATH_SEGMENT = String.raw`[^\s<>"'|?*:,#;!()\[\]{}，。；：！？（）【】「」『』《》〈〉…—\\/]+`

/**
 * Bare local paths in prose. The four alternatives cover Windows drive,
 * UNC, slash/relative-prefixed, and workspace-relative spellings. Boundaries
 * keep URL interiors and CJK prose from being read as paths; the caller still
 * requires a filename extension so ordinary prose and directory names stay
 * inert.
 */
const LOCAL_PATH_TEXT = new RegExp([
  String.raw`(?<![A-Za-z0-9])[A-Za-z]:[\\/](?:${PATH_SEGMENT}[\\/])*${PATH_SEGMENT}(?::\d+(?:-\d+)?)?`,
  String.raw`(?<![\\/])\\\\${PATH_SEGMENT}[\\/](?:${PATH_SEGMENT}[\\/])*${PATH_SEGMENT}(?::\d+(?:-\d+)?)?`,
  String.raw`(?<![\p{L}\p{N}_.\\/-])(?:\.{1,2}[\\/]|\/)(?:${PATH_SEGMENT}[\\/])*${PATH_SEGMENT}(?::\d+(?:-\d+)?)?`,
  String.raw`(?<![\p{L}\p{N}_.\\/-])[A-Za-z0-9_.@+-]+[\\/](?:${PATH_SEGMENT}[\\/])*${PATH_SEGMENT}(?::\d+(?:-\d+)?)?`,
].join('|'), 'gu')

const FILE_EXTENSION = /\.[A-Za-z][A-Za-z0-9]{0,11}$/u

/** A path segment ending in a file extension; directories and prose stay plain. */
function hasFileExtension(value: string): boolean {
  const withoutLocation = value.replace(/:\d+(?:-\d+)?$/u, '')
  const separator = Math.max(withoutLocation.lastIndexOf('/'), withoutLocation.lastIndexOf('\\'))
  return FILE_EXTENSION.test(withoutLocation.slice(separator + 1))
}

/** Split one authored text value into plain text and local file paths. */
export function splitLocalPathText(value: string): Array<{ kind: 'text'; value: string } | { kind: 'path'; value: string }> {
  const parts: Array<{ kind: 'text'; value: string } | { kind: 'path'; value: string }> = []
  let end = 0
  for (const match of value.matchAll(LOCAL_PATH_TEXT)) {
    let token = match[0]
    while (token.endsWith('.')) token = token.slice(0, -1)
    if (!hasFileExtension(token)) continue
    if (match.index > end) parts.push({ kind: 'text', value: value.slice(end, match.index) })
    parts.push({ kind: 'path', value: token })
    end = match.index + token.length
  }
  if (parts.length === 0) return [{ kind: 'text', value }]
  if (end < value.length) parts.push({ kind: 'text', value: value.slice(end) })
  return parts
}

/**
 * The local path a standalone inline-code token names, or undefined when the
 * token is anything else. A path token must carry a filename extension.
 * @param value - The inline-code value exactly as authored.
 * @returns The authored path token, including any `:line` suffix, or undefined.
 */
export function singleLocalPath(value: string): string | undefined {
  const parts = splitLocalPathText(value)
  return parts.length === 1 && parts[0]?.kind === 'path' ? parts[0].value : undefined
}

/**
 * Link bare local file paths found in a parsed document's text nodes. Explicit
 * Markdown links keep their own handling; their labels are not scanned again.
 * @param root - Parsed Markdown tree, modified in place.
 * @returns The same root with local path text replaced by link nodes.
 */
export function recoverLocalLinks(root: Root): Root {
  const visit = (node: Root | RootContent, inLink: boolean): void => {
    if (!('children' in node)) return
    const nested = inLink || node.type === 'link' || node.type === 'linkReference'
    const children: RootContent[] = []
    for (const child of node.children) {
      if (child.type === 'text' && !nested) {
        const parts = splitLocalPathText(child.value)
        if (parts.length === 1 && parts[0]?.kind === 'text') {
          children.push(child)
          continue
        }
        for (const part of parts) {
          if (part.kind === 'text') {
            if (part.value !== '') children.push({ type: 'text', value: part.value })
          } else {
            children.push({
              type: 'link',
              url: part.value.replaceAll('%', '%25'),
              title: null,
              children: [{ type: 'text', value: part.value }],
            } satisfies Link)
          }
        }
        continue
      }
      visit(child, nested)
      children.push(child)
    }
    ;(node as { children: RootContent[] }).children = children
  }
  visit(root, false)
  return root
}

/**
 * Decode a file destination with a fragment, line range, or line/column suffix.
 * Explicit relative, slash/backslash-rooted, and Windows drive paths take
 * precedence over URLs. Other parseable absolute URLs are not file links.
 * Fragments take precedence over colon suffixes; invalid locations open the
 * file without selecting a line. Columns are consumed but not selected.
 * Percent-encode literal `?`, `#`, and numeric colon suffixes in filenames.
 * @param value - Parsed Markdown link destination.
 * @returns A local path and optional first line, or undefined for URLs,
 * fragment-only links, queries, malformed escapes, or control characters.
 */
export function parseFileLink(value: string): { path: string; line?: number } | undefined {
  const hash = value.indexOf('#')
  const destination = hash < 0 ? value : value.slice(0, hash)
  if (destination.includes('?')) return undefined
  let path: string
  try {
    path = decodeURIComponent(destination)
  } catch (_error) {
    // Malformed percent escapes cannot identify a file unambiguously.
    return undefined
  }
  if (path.length === 0 || /[\u0000-\u001f\u007f]/.test(path)) return undefined
  if (!isExplicitFilePath(path) && URL.canParse(path)) return undefined
  const suffix = hash < 0 ? /:(\d+)(?::\d+|-(\d+))?$/.exec(destination) : null
  if (suffix !== null) path = path.slice(0, -suffix[0].length)
  if (path.length === 0) return undefined
  const match = suffix ?? (hash < 0 ? null : /^L(\d+)(?:-L(\d+))?$/.exec(value.slice(hash + 1)))
  if (match === null) return { path }
  const line = Number(match[1])
  const end = match[2] === undefined ? line : Number(match[2])
  if (!Number.isSafeInteger(line) || !Number.isSafeInteger(end) || line < 1 || end < line) return { path }
  return { path, line }
}

/** Shorten a label that repeats its destination, keeping any authored line suffix. */
export function compactFileLinkLabel(label: string, path: string): string {
  const separator = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  if (separator < 0 || separator === path.length - 1) return label
  const location = label.slice(path.length)
  if (label.slice(0, path.length).replaceAll('\\', '/') !== path.replaceAll('\\', '/')
    || !/^(?::\d+(?:[-:]\d+)?|#L\d+(?:-L\d+)?)?$/u.test(location)) return label
  return label.slice(separator + 1)
}
