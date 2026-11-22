import contextlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import probe_rs_exec  # noqa: E402
from probe_rs_exec import run_command  # noqa: E402


def child(*lines: str) -> list[str]:
    """本机 Python 子进程夹具：不依赖探针，只验证退出与收尾语义。"""
    return [sys.executable, "-I", "-S", "-B", "-c", "\n".join(lines)]


class ProbeExitTests(unittest.TestCase):
    def test_natural_zero_exit_succeeds(self):
        result = run_command("attach", child("raise SystemExit(0)"))
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["details"]["returncode"], 0)
        self.assertFalse(result["details"]["terminated"])
        self.assertEqual(result["details"]["stop_reason"], "natural_exit")

    def test_natural_nonzero_exit_fails_for_attach_run_and_info(self):
        for action in ("attach", "run", "info"):
            with self.subTest(action=action):
                result = run_command(action, child("raise SystemExit(42)"))
                self.assertEqual(result["status"], "error")
                self.assertEqual(result["error"]["code"], "nonzero_exit")
                self.assertEqual(result["details"]["returncode"], 42)
                self.assertFalse(result["details"]["terminated"])
                self.assertEqual(result["details"]["stop_reason"], "natural_exit")

    def test_duration_failure_before_deadline_keeps_duration_and_fails(self):
        result = run_command("run", child("raise SystemExit(42)"), duration=5)
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "nonzero_exit")
        self.assertEqual(result["details"]["returncode"], 42)
        self.assertEqual(result["details"]["duration"], 5)
        self.assertEqual(result["details"]["stop_reason"], "natural_exit")
        self.assertFalse(result["details"]["terminated"])

    def test_duration_deadline_termination_reports_local_observation_only(self):
        result = run_command("run", child("import time", "time.sleep(30)"), duration=0.2)
        self.assertEqual(result["status"], "ok")
        self.assertTrue(result["details"]["terminated"])
        self.assertEqual(result["details"]["stop_reason"], "duration_elapsed")
        self.assertEqual(result["details"]["duration"], 0.2)
        self.assertIn("观察", result["summary"])
        self.assertNotIn("完成", result["summary"])
        self.assertLess(result["details"]["elapsed_ms"], 10_000)

    def test_missing_executable_reports_precise_error(self):
        missing = str(Path(tempfile.gettempdir()) / "probe-rs-does-not-exist-42.exe")
        result = run_command("attach", [missing])
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "exe_not_found")
        self.assertIn(missing, result["error"]["message"])

    def test_cleanup_timeout_reports_actual_wait_and_unknown_result(self):
        class StuckProcess:
            returncode = None

            def __init__(self):
                self.terminated = False
                self.killed = False

            def poll(self):
                return None

            def terminate(self):
                self.terminated = True

            def kill(self):
                self.killed = True

            def communicate(self, timeout=None):
                raise subprocess.TimeoutExpired("probe-rs", timeout)

            def wait(self, timeout=None):
                raise subprocess.TimeoutExpired("probe-rs", timeout)

        process = StuckProcess()
        with patch.object(probe_rs_exec.subprocess, "Popen", return_value=process):
            result = run_command("run", ["probe-rs", "run"], duration=0.5)
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "cleanup_timeout")
        self.assertNotIn("120s", result["error"]["message"])
        self.assertRegex(result["error"]["message"], r"收尾等待 0\.\ds 超时")
        self.assertIn("结果未知", result["error"]["message"])
        self.assertTrue(result["details"]["terminated"])
        self.assertEqual(result["details"]["stop_reason"], "cleanup_timeout")
        self.assertEqual(result["details"]["duration"], 0.5)
        self.assertTrue(process.terminated)
        self.assertTrue(process.killed)


class ProbeCliPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.workspace = Path(self.temp.name)
        self.config_path = self.workspace / ".embeddedskills" / "config.json"
        self.real_run_command = probe_rs_exec.run_command

    def tearDown(self):
        self.temp.cleanup()

    def run_main(self, *extra_args: str, process: list[str], duration: float = 0.0):
        def wrapped(action, cmd, duration=0):
            return self.real_run_command(action, process, duration if duration else 0)

        argv = ["probe_rs_exec.py", "attach", "--chip", "STM32F407VGTx",
                "--workspace", str(self.workspace), "--json",
                *(["--duration", str(duration)] if duration else []), *extra_args]
        output = io.StringIO()
        with patch.object(sys, "argv", argv), \
                patch.object(probe_rs_exec, "run_command", side_effect=wrapped), \
                contextlib.redirect_stdout(output):
            try:
                probe_rs_exec.main()
                code = 0
            except SystemExit as exc:
                code = exc.code if isinstance(exc.code, int) else 1
        return code, json.loads(output.getvalue())

    def test_natural_failure_exits_nonzero_without_persisting_config(self):
        code, payload = self.run_main(process=child("raise SystemExit(42)"))
        self.assertEqual(code, 1)
        self.assertEqual(payload["status"], "error")
        self.assertEqual(payload["details"]["returncode"], 42)
        self.assertFalse(self.config_path.exists())

    def test_natural_success_persists_project_config(self):
        code, payload = self.run_main(process=child("raise SystemExit(0)"))
        self.assertEqual(code, 0)
        self.assertEqual(payload["status"], "ok")
        saved = json.loads(self.config_path.read_text(encoding="utf-8"))
        self.assertEqual(saved["probe-rs"]["chip"], "STM32F407VGTx")

    def test_deadline_termination_does_not_claim_or_persist_success(self):
        code, payload = self.run_main(process=child("import time", "time.sleep(30)"), duration=0.2)
        self.assertEqual(code, 0)
        self.assertEqual(payload["status"], "ok")
        self.assertTrue(payload["details"]["terminated"])
        self.assertEqual(payload["details"]["stop_reason"], "duration_elapsed")
        self.assertNotIn("完成", payload["summary"])
        self.assertFalse(self.config_path.exists())


if __name__ == "__main__":
    unittest.main()
