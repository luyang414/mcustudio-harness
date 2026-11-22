import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "cppcheck_summary.py"


class CppcheckSummaryTest(unittest.TestCase):
    def parse_report(self, xml):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as directory:
            report = Path(directory) / "report.xml"
            report.write_text(xml, encoding="utf-8")
            return subprocess.run([sys.executable, "-B", str(SCRIPT), str(report)],
                                  capture_output=True, text=True, check=False)

    def test_counts_diagnostics_without_counting_their_locations(self):
        result = self.parse_report("""\
<results version="2"><cppcheck version="2.17"/>
<errors>
  <error id="misra-c2012-2.7" severity="style"><location file="main.c" line="8"/></error>
  <error id="nullPointer" severity="error"><location file="main.c" line="9"/><location file="main.c" line="11"/></error>
  <error id="nullPointer" severity="error"/>
</errors></results>
""")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["total"], 3)
        self.assertEqual(report["bySeverity"], {"error": 2, "style": 1})
        self.assertEqual(report["byCheckId"], {"misra-c2012-2.7": 1, "nullPointer": 2})

    def test_empty_report_and_mixed_stream_are_distinct(self):
        report = '<results version="2"><cppcheck version="2.17"/><errors/></results>'
        empty = self.parse_report(report)
        self.assertEqual(empty.returncode, 0, empty.stderr)
        self.assertEqual(json.loads(empty.stdout)["total"], 0)
        invalid = self.parse_report("Checking main.c ...\n" + report)
        self.assertEqual(invalid.returncode, 1)
        self.assertFalse(invalid.stdout)
        self.assertIn("cppcheck-summary:", invalid.stderr)


if __name__ == "__main__":
    unittest.main()
