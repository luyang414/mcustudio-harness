import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "rtos_evidence.py"


class RtosEvidenceTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    def invoke(self, *args):
        return subprocess.run([sys.executable, "-B", str(SCRIPT), *map(str, args)],
                              capture_output=True, text=True, check=False)

    def test_identify_reports_each_kernel_and_ambiguity(self):
        cases = {
            "freertos": "pxCurrentTCB B 20000000 4\nvTaskStartScheduler T 8000400 20\n",
            "rt-thread": "rt_thread_init T 8000140 2c\nrt_thread_startup T 8000180 18\n",
            "zephyr": "_kernel b 20000010 a0\nz_cstart T 8000040 40\n",
        }
        listing = self.root / "nm.txt"
        for expected, content in (*cases.items(), (None, "".join(cases.values()))):
            with self.subTest(kernel=expected):
                listing.write_text(content, encoding="utf-8-sig")
                result = self.invoke("identify", listing)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout)["candidates"], [expected] if expected else list(cases))
        listing.write_text("pxCurrentTCB B 20000000 4\n", encoding="utf-8")
        self.assertEqual(json.loads(self.invoke("identify", listing).stdout)["candidates"], [])
        listing.write_text("20000000 B pxCurrentTCB\n", encoding="utf-8")
        self.assertEqual(self.invoke("identify", listing).returncode, 1)

    def test_stack_fill_direction_and_exact_range(self):
        dump = self.root / "stack.bin"
        dump.write_bytes(b"\xa5\xa5\x01\xa5")
        for growth, expected in (("down", 2), ("up", 1)):
            with self.subTest(growth=growth):
                result = self.invoke("stack-fill", dump, "--size", 4, "--growth", growth, "--fill", "0xa5")
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(result.stdout)["contiguousFillBytes"], expected)
        result = self.invoke("stack-fill", dump, "--size", 8, "--growth", "down", "--fill", "0xa5")
        self.assertEqual(result.returncode, 1)
        self.assertIn("expected 8", result.stderr)


if __name__ == "__main__":
    unittest.main()
