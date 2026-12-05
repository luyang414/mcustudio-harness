import contextlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import jlink_exec


SUCCESS = "J-Link>loadfile\nDownloading file [test firmware.hex]...O.K.\nJ-Link>r\n"


class JLinkFlashTests(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory()
        self.addCleanup(workspace.cleanup)
        self.workspace = Path(workspace.name).resolve()
        self.exe = self.workspace / "JLink.exe"
        self.exe.touch()
        self.scripts = []

    def cli(self, action="flash", *, extra=(), code=0, stdout=SUCCESS, stderr=""):
        def commander(argv, **kwargs):
            script_path = Path(argv[argv.index("-CommandFile") + 1])
            self.scripts.append(script_path.read_text(encoding="utf-8"))
            return subprocess.CompletedProcess(argv, code, stdout, stderr)

        args = ["jlink_exec.py", action, "--exe", str(self.exe), "--device", "fixture",
                "--workspace", str(self.workspace), "--json", *extra]
        output = io.StringIO()
        exit_code = 0
        with patch.object(sys, "argv", args), patch.object(jlink_exec, "load_local_config", return_value={}), \
                patch.object(jlink_exec.subprocess, "run", side_effect=commander), contextlib.redirect_stdout(output):
            try:
                jlink_exec.main()
            except SystemExit as exc:
                exit_code = exc.code
        return json.loads(output.getvalue()), exit_code

    def test_download_uses_quoted_hex_and_bin_paths(self):
        for suffix, action, address in ((".hex", "loadfile", ""), (".bin", "loadbin", "0x08000000")):
            with self.subTest(suffix=suffix):
                firmware = self.workspace / f"test firmware{suffix}"
                firmware.touch()
                extra = ["--file", str(firmware)]
                if address:
                    extra.extend(["--address", address])
                result, code = self.cli(extra=extra)
                self.assertEqual(code, 0, result)
                self.assertEqual(result["status"], "ok")
                self.assertTrue(result["details"]["verified"])
                expected = f'{action} "{firmware}"' + (f",{address}" if address else "")
                self.assertIn(expected, self.scripts[-1].splitlines())
                self.assertIn("last_flash", jlink_exec.load_workspace_state(str(self.workspace)))

    def test_flash_fails_without_a_successful_download_in_this_process(self):
        firmware = self.workspace / "app.hex"
        firmware.touch()
        scenarios = (
            (0, "", ""),
            (0, "Connecting... O.K.\nJ-Link>r\n", ""),
            (0, "Downloading file [app.hex]\nJ-Link>r\nReset... O.K.\n", ""),
            (0, SUCCESS, "Programming failed\n"),
            (1, SUCCESS, ""),
        )
        for code, stdout, stderr in scenarios:
            with self.subTest(code=code, stdout=stdout, stderr=stderr):
                result, exit_code = self.cli(
                    extra=["--file", str(firmware)], code=code, stdout=stdout, stderr=stderr,
                )
                self.assertEqual(exit_code, 1, result)
                self.assertEqual(result["status"], "error")
                self.assertIn("message", result["error"])
                self.assertFalse(result["details"]["verified"])
                self.assertEqual(result["details"]["errorlevel"], code)
                self.assertNotIn("last_flash", jlink_exec.load_workspace_state(str(self.workspace)))

    def test_rejects_invalid_firmware_file_arguments_before_commander(self):
        for file, error in (
            ('bad"path.hex', "invalid_file_path"),
            ("bad\npath.hex", "invalid_file_path"),
            ("test.bin", "missing_address"),
        ):
            with self.subTest(file=file):
                result, exit_code = self.cli(extra=["--file", file])
                self.assertEqual(exit_code, 1)
                self.assertEqual(result["error"]["code"], error)
                self.assertEqual(self.scripts, [])

    def test_info_keeps_its_success_without_a_download(self):
        result, exit_code = self.cli("info", stdout="Firmware: J-Link fixture\nS/N: 1234\n")
        self.assertEqual(exit_code, 0, result)
        self.assertEqual(result["details"]["serial_no"], "1234")
        self.assertNotIn("last_flash", jlink_exec.load_workspace_state(str(self.workspace)))
