import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "makefile_inspect.py"


class MakefileInspectTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="make project ")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()

    def inspect(self, path):
        return subprocess.run(
            [sys.executable, "-B", SCRIPT, path], capture_output=True, text=True
        )

    def test_uses_make_precedence_and_reports_static_hints_without_execution(self):
        (self.root / "Makefile").write_text("other:\n", encoding="utf-8")
        makefile = self.root / "GNUmakefile"
        makefile.write_text(
            "TARGET := demo # comment\n"
            "CROSS_COMPILE ?= arm-none-eabi-\n"
            "OUT = $(shell touch ignored)\n"
            ".PHONY: all \\\n  clean\n"
            "include board.mk\n"
            "all firmware: setup\n"
            "\tfake-target: value\n"
            "%.o: %.c\n"
            "export MODE=debug\n",
            encoding="utf-8",
        )
        result = self.inspect(self.root)
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["makefile"], str(makefile))
        self.assertEqual(report["targets"], ["all", "clean", "firmware"])
        self.assertEqual(report["includes"], ["board.mk"])
        self.assertEqual(report["assignments"]["TARGET"], ["demo"])
        self.assertEqual(report["assignments"]["CROSS_COMPILE"], ["arm-none-eabi-"])
        self.assertEqual(report["assignments"]["OUT"], ["$(shell touch ignored)"])
        self.assertEqual(report["assignments"]["MODE"], ["debug"])

    def test_explicit_file_and_missing_selection(self):
        selected = self.root / "alternate.mk"
        selected.write_text("firmware:\n", encoding="utf-8")
        result = self.inspect(selected)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["targets"], ["firmware"])
        result = self.inspect(self.root)
        self.assertEqual(result.returncode, 2)
        self.assertIn("no GNU make entry file", result.stderr)
