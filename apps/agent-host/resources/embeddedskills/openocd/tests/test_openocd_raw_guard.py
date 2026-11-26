import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

SCRIPTS_DIR = Path(__file__).resolve().parents[1] / "scripts"
sys.path.insert(0, str(SCRIPTS_DIR))

import openocd_run  # noqa: E402


class RawOperationModeGuardTest(unittest.TestCase):
    def test_operation_mode_three_rejects_raw_before_dispatch(self):
        with tempfile.TemporaryDirectory() as tmp:
            workspace = Path(tmp)
            config = workspace / "skill-config.json"
            config.write_text(
                json.dumps({"exe": "openocd", "operation_mode": 3}),
                encoding="utf-8",
            )
            stdout = io.StringIO()
            argv = [
                "openocd_run.py",
                "raw",
                "--command",
                "init",
                "targets",
                "--config",
                str(config),
                "--workspace",
                str(workspace),
                "--json",
            ]

            with (
                mock.patch.object(sys, "argv", argv),
                mock.patch.object(
                    openocd_run.subprocess,
                    "run",
                    side_effect=AssertionError("raw must not dispatch"),
                ),
                contextlib.redirect_stdout(stdout),
            ):
                with self.assertRaises(SystemExit) as raised:
                    openocd_run.main()

            self.assertEqual(raised.exception.code, 1)
            payload = json.loads(stdout.getvalue())
            self.assertEqual(payload["status"], "error")
            self.assertEqual(payload["action"], "raw")
            self.assertEqual(payload["error"]["code"], "confirmation_required")


if __name__ == "__main__":
    unittest.main()
