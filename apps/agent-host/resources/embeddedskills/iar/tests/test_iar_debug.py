import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS))
import iar_debug


class IarDebugTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="iar debug ")
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()
        self.settings = self.root / "settings"
        self.settings.mkdir()
        self.project = self.root / "Board.ewp"
        self.project.write_text("""
            <project><configuration><name>Debug Trace</name><toolchain><name>ARM</name></toolchain>
              <settings><name>General</name><data><option><name>ExePath</name>
                <state>$PROJ_DIR$/out</state>
              </option></data></settings>
            </configuration></project>
        """, encoding="utf-8")
        self.general = self.settings / "Board.Debug Trace.general.xcl"
        self.driver = self.settings / "Board.Debug Trace.driver.xcl"
        self.general.write_text("armPROC.dll\narmJET.dll\nold.out\n", encoding="utf-8")
        self.driver.write_text("--device=PY32F072ExB\n--jet_probe=cmsisdap\n", encoding="utf-8")
        self.image = self.root / "out" / "Board.out"
        self.image.parent.mkdir()
        self.image.write_bytes(b"firmware")
        self.executable = self.root / "CSpyBat.exe"
        self.executable.touch()
        self.macro = self.root / "capture.mac"
        self.macro.touch()
        self.inputs = ["--project", str(self.project), "--configuration", "Debug Trace"]
        self.plan = ["--debug-file", str(self.image), "--cspybat", str(self.executable)]
        self.run = [*self.inputs, *self.plan, "--download", "--macro", str(self.macro), "--timeout-ms", "15000"]

    def test_inspects_only_the_selected_configuration_without_launching_a_tool(self):
        with patch.object(iar_debug.subprocess, "run") as native:
            receipt, code = iar_debug.execute(["inspect", *self.inputs, *self.plan])
        native.assert_not_called()
        self.assertEqual(code, 0)
        self.assertEqual(receipt["details"]["general_xcl"], str(self.general))
        self.assertEqual(receipt["details"]["driver_xcl"], str(self.driver))

    def test_missing_generated_file_and_mismatched_image_stop_before_launch(self):
        outside = self.root / "Other.out"
        outside.write_bytes(b"other")
        with patch.object(iar_debug.subprocess, "run") as native:
            receipt, code = iar_debug.execute(["inspect", *self.inputs, *self.plan, "--debug-file", str(outside)])
            self.assertNotEqual(code, 0)
            self.assertEqual(receipt["error"]["code"], "invalid_configuration")
            self.driver.unlink()
            receipt, code = iar_debug.execute(["run", *self.run])
            self.assertNotEqual(code, 0)
            self.assertIn("driver.xcl", receipt["error"]["message"])
        native.assert_not_called()

    def test_preserves_generated_backend_and_requires_breakpoint_data(self):
        output = subprocess.CompletedProcess([], 0, "CSpyBat terminating.\n", "MCUSTUDIO_CSPY_HIT percent=100 pulse=1000\n")
        with patch.object(iar_debug.subprocess, "run", return_value=output) as native:
            receipt, code = iar_debug.execute(["run", *self.run])
        self.assertEqual(code, 0)
        self.assertEqual(receipt["details"]["observations"], ["percent=100 pulse=1000"])
        self.assertEqual(native.call_args.args[0], [
            str(self.executable), "-f", str(self.general), f"--debug_file={self.image}",
            "--macro", str(self.macro), "--timeout", "15000", "--backend", "-f", str(self.driver),
        ])
        self.assertEqual(native.call_args.kwargs["cwd"], self.root)

    def test_native_zero_does_not_hide_timeout_or_missing_breakpoint(self):
        for returncode, stderr, expected in (
            (0, "Execution time limit exceeded: 18487 (max 15000)", "debug_timeout"),
            (0, "", "breakpoint_not_observed"),
            (1, "MCUSTUDIO_CSPY_HIT misleading", "cspybat_failed"),
        ):
            with self.subTest(expected), patch.object(iar_debug.subprocess, "run", return_value=
                    subprocess.CompletedProcess([], returncode, "CSpyBat terminating.\n", stderr)):
                receipt, code = iar_debug.execute(["run", *self.run])
                self.assertNotEqual(code, 0)
                self.assertEqual(receipt["error"]["code"], expected)
                self.assertEqual(receipt["details"]["returncode"], returncode)

    def test_cli_requires_explicit_download_flag(self):
        without_download = [arg for arg in self.run if arg != "--download"]
        completed = subprocess.run([sys.executable, "-B", str(SCRIPTS / "iar_debug.py"), "run", *without_download],
                                   capture_output=True, text=True)
        self.assertEqual(completed.returncode, 2)
        self.assertIn("--download", completed.stderr)

    def test_cli_inspect_returns_json_for_read_only_use(self):
        completed = subprocess.run([sys.executable, "-B", str(SCRIPTS / "iar_debug.py"), "inspect", *self.inputs, *self.plan],
                                   capture_output=True, text=True)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(json.loads(completed.stdout)["status"], "ok")
