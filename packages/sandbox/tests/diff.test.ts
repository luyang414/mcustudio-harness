import { describe, expect, it } from 'vitest'
import { applyUnifiedDiff, DiffError, diffTargetPath } from '../src/index.ts'

const BASE = 'void main(void) {\n  delay(100);\n  tick();\n}\n'
const DIFF = [
  '--- a/src/main.c',
  '+++ b/src/main.c',
  '@@ -1,4 +1,4 @@',
  ' void main(void) {',
  '-  delay(100);',
  '+  delay_ms(100);',
  '   tick();',
  ' }',
  '',
].join('\n')

describe('unified diff', () => {
  it('应用替换并保留未命中行', () => {
    expect(applyUnifiedDiff(BASE, DIFF)).toBe('void main(void) {\n  delay_ms(100);\n  tick();\n}\n')
  })

  it('支持纯新增与纯删除', () => {
    const insert = '--- a/a.txt\n+++ b/a.txt\n@@ -1,1 +1,2 @@\n a\n+b\n'
    expect(applyUnifiedDiff('a\n', insert)).toBe('a\nb\n')
    const remove = '--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,1 @@\n a\n-b\n'
    expect(applyUnifiedDiff('a\nb\n', remove)).toBe('a\n')
  })

  it('CRLF 基线保持 CRLF', () => {
    const base = 'void main(void) {\r\n  delay(100);\r\n  tick();\r\n}\r\n'
    const result = applyUnifiedDiff(base, DIFF)
    expect(result).toBe('void main(void) {\r\n  delay_ms(100);\r\n  tick();\r\n}\r\n')
    expect(result).toContain('\r\n')
  })

  it('负向：基线不匹配 -> no-match', () => {
    expect(() => applyUnifiedDiff('void main(void) {\n  delay(999);\n}\n', DIFF)).toThrow(DiffError)
  })

  it('负向：路径穿越与绝对路径被拒', () => {
    expect(() => diffTargetPath('--- a/x\n+++ b/../../etc/passwd\n')).toThrow(/unsafe/)
    expect(() => diffTargetPath('--- a/x\n+++ /etc/passwd\n')).toThrow(/unsafe/)
  })

  it('负向：hunk 起始行号越界 -> no-match', () => {
    const beyond = '--- a/a\n+++ b/a\n@@ -100,0 +100,1 @@\n+EVIL\n'
    expect(() => applyUnifiedDiff('a\nb\n', beyond)).toThrow(/beyond EOF/)
  })

  it('负向：newStart 小于 1 被拒', () => {
    const bad = '--- a/a\n+++ b/a\n@@ -1,1 +0,1 @@\n-a\n+b\n'
    expect(() => applyUnifiedDiff('a\n', bad)).toThrow(/invalid hunk target start/)
  })

  it('负向：newCount 与实际新增行数不符被拒', () => {
    const bad = '--- a/a\n+++ b/a\n@@ -1,2 +999,9 @@\n a\n-b\n+B\n'
    expect(() => applyUnifiedDiff('a\nb\n', bad)).toThrow(/hunk expects 9 new lines, produced 2/)
  })

  it('负向：没有 hunk 视为非法', () => {
    expect(() => applyUnifiedDiff('a\n', '--- a/a\n+++ b/a\n')).toThrow(/no hunks/)
  })
})
