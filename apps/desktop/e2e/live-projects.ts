import { basename, dirname, isAbsolute } from 'node:path'

/** Controlled acceptance projects, not newly discovered repository defects. */
export function liveProject(stack: 'typescript' | 'python') {
  if (stack === 'typescript') return {
    command: 'node', executable: process.execPath, trustedPath: dirname(process.execPath),
    args: ['--test', '--test-isolation=none', 'tests/report.test.mjs'],
    editable: ['src/inventory.ts', 'src/report.ts'],
    files: {
      'package.json': '{"type":"module","scripts":{"test":"node --test --test-isolation=none tests/report.test.mjs"}}\n',
      'src/inventory.ts': 'export type Row = { sku: string; quantity: number }\nexport function totalQuantity(rows: Row[]): number { return rows.length }\n',
      'src/report.ts': "import { totalQuantity, type Row } from './inventory.ts'\nexport function buildReport(rows: Row[]) { return { lineCount: rows.length, totalQuantity: totalQuantity(rows) } }\n",
      'tests/report.test.mjs': `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { totalQuantity } from '../src/inventory.ts';
import { buildReport } from '../src/report.ts';
test('quantity sums values, not lines', () => assert.equal(totalQuantity([{sku:'A',quantity:2},{sku:'A',quantity:3}]), 5));
test('empty input remains zero', () => assert.equal(totalQuantity([]), 0));
test('report groups duplicate SKUs and sorts them without mutating rows', () => {
  const rows = Object.freeze([Object.freeze({sku:'B',quantity:4}),Object.freeze({sku:'A',quantity:2}),Object.freeze({sku:'B',quantity:3})]);
  assert.deepEqual(buildReport(rows), {lineCount:3,totalQuantity:9,bySku:[{sku:'A',quantity:2},{sku:'B',quantity:7}]});
});
test('empty report has empty groups', () => assert.deepEqual(buildReport([]), {lineCount:0,totalQuantity:0,bySku:[]}));
`,
    },
    requirement: '修复 totalQuantity 把行数当数量的问题；在 inventory.ts 中新增按 sku 汇总并按 sku 升序排列的函数，再由 report.ts 调用它，buildReport 增加 bySku 数组（每项 sku/quantity）。不改变输入和原 lineCount/totalQuantity 接口。',
  }
  const executable = process.env.MCU_LIVE_PYTHON ?? 'python'
  return {
    command: basename(executable), executable, trustedPath: isAbsolute(executable) ? dirname(executable) : undefined,
    args: ['-B', '-m', 'unittest', 'discover', '-s', 'tests', '-v'],
    editable: ['inventory.py', 'report.py'],
    files: {
      'inventory.py': 'def total_quantity(rows):\n    return len(rows)\n',
      'report.py': 'from inventory import total_quantity\n\ndef build_report(rows):\n    return {"line_count": len(rows), "total_quantity": total_quantity(rows)}\n',
      'tests/test_report.py': `import unittest
from inventory import total_quantity
from report import build_report

class ReportTest(unittest.TestCase):
    def test_quantity_sums_values_not_lines(self):
        self.assertEqual(total_quantity([{"sku":"A","quantity":2},{"sku":"A","quantity":3}]), 5)
    def test_empty_input_remains_zero(self):
        self.assertEqual(total_quantity([]), 0)
    def test_report_groups_skus_without_mutating_rows(self):
        rows = [{"sku":"B","quantity":4},{"sku":"A","quantity":2},{"sku":"B","quantity":3}]
        original = [dict(row) for row in rows]
        self.assertEqual(build_report(rows), {"line_count":3,"total_quantity":9,"by_sku":[{"sku":"A","quantity":2},{"sku":"B","quantity":7}]})
        self.assertEqual(rows, original)
    def test_empty_report_has_empty_groups(self):
        self.assertEqual(build_report([]), {"line_count":0,"total_quantity":0,"by_sku":[]})
`,
    },
    requirement: '修复 total_quantity 把行数当数量的问题；在 inventory.py 中新增按 sku 汇总并按 sku 升序排列的函数，再由 report.py 调用它，build_report 增加 by_sku 列表（每项 sku/quantity）。不改变输入和原 line_count/total_quantity 接口。',
  }
}
