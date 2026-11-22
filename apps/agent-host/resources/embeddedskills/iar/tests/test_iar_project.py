import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "iar_project.py"


class IarProjectTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="iar project ")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.project = self.root / "firmware.ewp"

    def inspect(self, xml, *arguments):
        self.project.write_text(xml, encoding="utf-8")
        return subprocess.run(
            [sys.executable, "-B", SCRIPT, self.project, *arguments],
            capture_output=True,
            text=True,
        )

    def test_selects_one_configuration_and_its_executable_directory(self):
        output = self.root / "Debug" / "Exe"
        output.mkdir(parents=True)
        artifact = output / "firmware.out"
        artifact.touch()
        (output / "old.o").touch()
        result = self.inspect(r"""
            <project>
              <configuration>
                <name>Debug Trace</name><toolchain><name>ARM</name></toolchain>
                <settings><name>General</name><data><option><name>ExePath</name>
                  <state>$PROJ_DIR$\Debug\Exe</state>
                </option></data></settings>
              </configuration>
              <configuration>
                <name>Release</name>
                <settings><name>General</name><data><option><name>ExePath</name>
                  <state>$CUSTOM_ROOT$/out</state>
                </option></data></settings>
              </configuration>
            </project>
        """, "--configuration", "Debug Trace")
        self.assertEqual(result.returncode, 0, result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(report["configurations"][0]["toolchain"], "ARM")
        self.assertEqual(report["configurations"][1]["exe_directory"], None)
        self.assertEqual(report["selected"], "Debug Trace")
        self.assertEqual(report["artifact_candidates"], [str(artifact)])

    def test_reports_unknown_and_duplicate_configuration(self):
        for xml, error in (
            ("<project><configuration><name>Debug</name></configuration></project>",
             "unknown configuration"),
            ("<project><configuration><name>Debug</name></configuration>"
             "<configuration><name>Debug</name></configuration></project>",
             "duplicate configuration"),
        ):
            with self.subTest(error=error):
                result = self.inspect(xml, "--configuration", "Release")
                self.assertEqual(result.returncode, 2)
                self.assertIn(error, result.stderr)

    def test_rejects_malformed_xml(self):
        result = self.inspect("<project>")
        self.assertEqual(result.returncode, 2)
        self.assertIn("XML", result.stderr)
