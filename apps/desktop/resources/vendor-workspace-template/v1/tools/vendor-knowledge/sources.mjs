import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export function readSourceFile(root, path) {
  assert.ok(typeof path === 'string' && !/[:\\]/.test(path)
    && path.split('/').every(segment => segment && segment !== '.' && segment !== '..'), '来源相对路径无效')
  const source = realpathSync(join(root, path))
  const within = relative(realpathSync(root), source)
  assert.ok(within && within !== '..' && !/^[.][.][\\/]/.test(within) && !isAbsolute(within), '来源路径超出已指定的资料目录')
  return readFileSync(source)
}

export function verifySource(root, source) {
  if (source.files === undefined) {
    const bytes = readSourceFile(root, source.path)
    const digest = sha256(bytes)
    assert.equal(digest, source.sha256, source.id + ' 摘要不符')
    return { digest: 'sha256:' + digest, bytes }
  }

  const tree = createHash('sha256')
  const files = new Map()
  for (const file of [...source.files].sort()) {
    const bytes = readSourceFile(root, source.path + '/' + file)
    tree.update(file + '\t' + bytes.length + '\t' + sha256(bytes) + '\n')
    files.set(file, bytes)
  }
  const digest = 'sha256-tree:' + tree.digest('hex')
  assert.equal(digest, source.digest, source.id + ' 摘要不符')
  return { digest, files }
}

export function extractPdfText(bytes, pages = []) {
  const code = [
    'import fitz, json, platform, sys',
    'with fitz.open(stream=sys.stdin.buffer.read(), filetype="pdf") as pdf:',
    '    pages = list(map(int, sys.argv[1:])) or range(1, len(pdf) + 1)',
    '    text = {p: pdf[p-1].get_text(sort=True) for p in pages}',
    '    print(json.dumps({"pages": text, "dependencies": {"python": platform.python_version(), "PyMuPDF": fitz.VersionBind}}))'
  ].join('\n')
  return JSON.parse(execFileSync('python', ['-c', code, ...pages.map(String)], {
    input: bytes, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024
  }))
}
