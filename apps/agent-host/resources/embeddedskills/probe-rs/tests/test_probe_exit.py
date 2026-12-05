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


class TimedProcessFixture:
    """确定性 Popen 夹具：第一次 communicate 触发时限，之后按脚本返回。"""

    def __init__(self, *, returncode: int, stdout: str = "", stderr: str = "",
                 terminate_error: Exception | None = None):
        self.returncode = None
        self.stdout = stdout
        self.stderr = stderr
        self.final_returncode = returncode
        self.terminate_error = terminate_error
        self.communicate_calls = 0
        self.terminate_calls = 0

    def poll(self):
        return None

    def terminate(self):
        self.terminate_calls += 1
        if self.terminate_error is not None:
            raise self.terminate_error

    def kill(self):
        pass

    def wait(self, timeout=None):
        return None

    def communicate(self, timeout=None):
        self.communicate_calls += 1
        if self.communicate_calls == 1:
            raise subprocess.TimeoutExpired("probe-rs", timeout)
        self.returncode = self.final_returncode
        return self.stdout, self.stderr


class ProbeExitTests(unittest.TestCase):
    def test_natural_zero_exit_succeeds(self):
        result = run_command("attach", child("raise SystemExit(0)"))
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["details"]["returncode"], 0)
        self.assertFalse(result["details"]["terminated"])
        self.assertFalse(result["details"]["termination_requested"])
        self.assertEqual(result["details"]["stop_reason"], "natural_exit")

    def test_natural_nonzero_exit_fails_for_attach_run_and_info(self):
        for action in ("attach", "run", "info"):
            with self.subTest(action=action):
                result = run_command(action, child("raise SystemExit(42)"))
                self.assertEqual(result["status"], "error")
                self.assertEqual(result["error"]["code"], "nonzero_exit")
                self.assertEqual(result["details"]["returncode"], 42)
                self.assertFalse(result["details"]["terminated"])
                self.assertFalse(result["details"]["termination_requested"])
                self.assertEqual(result["details"]["stop_reason"], "natural_exit")

    def test_natural_stderr_failure_preserves_output(self):
        result = run_command("attach", child(
            "import sys",
            "print('fatal: natural failure', file=sys.stderr)",
            "raise SystemExit(1)",
        ))
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "nonzero_exit")
        self.assertEqual(result["details"]["returncode"], 1)
        self.assertIn("fatal: natural failure", result["details"]["output"])
        self.assertFalse(result["details"]["termination_requested"])

    def test_known_diagnostic_keeps_structured_error(self):
        result = run_command("attach", child(
            "import sys",
            "print('No probes were found.', file=sys.stderr)",
            "raise SystemExit(1)",
        ))
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "no_probe_found")
        self.assertEqual(result["details"]["returncode"], 1)

    def test_timed_known_diagnostic_wins_over_unconfirmed_termination(self):
        # 已知诊断比“退出码可能来自终止”更具体，时限路径也必须保留原结构化错误。
        process = TimedProcessFixture(returncode=1, stderr="No probes were found.")
        with patch.object(probe_rs_exec.subprocess, "Popen", return_value=process):
            result = run_command("run", ["probe-rs", "run"], duration=0.5)
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "no_probe_found")
        self.assertEqual(result["details"]["returncode"], 1)
        self.assertTrue(result["details"]["termination_requested"])
        self.assertEqual(result["details"]["stop_reason"], "natural_exit")

    def test_duration_failure_before_deadline_keeps_duration_and_fails(self):
        result = run_command("run", child("raise SystemExit(42)"), duration=5)
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "nonzero_exit")
        self.assertEqual(result["details"]["returncode"], 42)
        self.assertEqual(result["details"]["duration"], 5)
        self.assertEqual(result["details"]["stop_reason"], "natural_exit")
        self.assertFalse(result["details"]["terminated"])
        self.assertFalse(result["details"]["termination_requested"])

    def test_duration_deadline_termination_is_unconfirmed(self):
        result = run_command("run", child("import time", "time.sleep(30)"), duration=0.2)
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "termination_unconfirmed")
        self.assertEqual(result["details"]["stop_reason"], "termination_unconfirmed")
        self.assertIn(result["details"]["returncode"], (1, -15))
        self.assertTrue(result["details"]["termination_requested"])
        self.assertFalse(result["details"]["terminated"])
        self.assertEqual(result["details"]["duration"], 0.2)
        self.assertIn(str(result["details"]["returncode"]), result["error"]["message"])
        self.assertIn("无法确认由包装器终止还是子进程自然失败", result["error"]["message"])
        self.assertIn("本地观察结束，目标状态未确认", result["error"]["message"])

    def test_late_natural_exit_one_cannot_be_claimed_as_stopped(self):
        process = TimedProcessFixture(returncode=1, stderr="fatal: natural failure")
        with patch.object(probe_rs_exec.subprocess, "Popen", return_value=process):
            result = run_command("run", ["probe-rs", "run"], duration=0.5)
        self.assertEqual(process.terminate_calls, 1)
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "termination_unconfirmed")
        self.assertEqual(result["details"]["returncode"], 1)
        self.assertEqual(result["details"]["stop_reason"], "termination_unconfirmed")
        self.assertTrue(result["details"]["termination_requested"])
        self.assertFalse(result["details"]["terminated"])
        self.assertEqual(result["details"]["duration"], 0.5)
        self.assertIn("fatal: natural failure", result["details"]["output"])
        self.assertIn("无法确认由包装器终止还是子进程自然失败", result["error"]["message"])
        self.assertIn("本地观察结束，目标状态未确认", result["error"]["message"])

    def test_terminate_oserror_uses_native_nonzero_exit(self):
        process = TimedProcessFixture(returncode=1, stderr="fatal: natural failure",
                                      terminate_error=OSError("process already exited"))
        with patch.object(probe_rs_exec.subprocess, "Popen", return_value=process):
            result = run_command("run", ["probe-rs", "run"], duration=0.5)
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["error"]["code"], "nonzero_exit")
        self.assertNotEqual(result["error"]["code"], "termination_unconfirmed")
        self.assertEqual(result["details"]["returncode"], 1)
        self.assertEqual(result["details"]["stop_reason"], "natural_exit")
        self.assertFalse(result["details"]["termination_requested"])
        self.assertFalse(result["details"]["terminated"])

    def test_terminate_then_zero_exit_is_natural_success(self):
        process = TimedProcessFixture(returncode=0)
        with patch.object(probe_rs_exec.subprocess, "Popen", return_value=process):
            result = run_command("run", ["probe-rs", "run"], duration=0.5)
        self.assertEqual(result["status"], "ok")
        self.assertEqual(result["details"]["returncode"], 0)
        self.assertEqual(result["details"]["stop_reason"], "natural_exit")
        self.assertTrue(result["details"]["termination_requested"])
        self.assertFalse(result["details"]["terminated"])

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
                self.terminate_calls = 0
                self.killed = False

            def poll(self):
                return None

            def terminate(self):
                self.terminate_calls += 1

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
        self.assertEqual(result["details"]["stop_reason"], "cleanup_timeout")
        self.assertTrue(result["details"]["termination_requested"])
        self.assertFalse(result["details"]["terminated"])
        self.assertEqual(result["details"]["duration"], 0.5)
        self.assertIn("cleanup_seconds", result["details"])
        self.assertEqual(process.terminate_calls, 1)
        self.assertTrue(process.killed)


class ProbeCliPersistenceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.workspace = Path(self.temp.name)
        self.config_path = self.workspace / ".mcustudio" / "embeddedskills" / "config.json"
        self.state_path = self.workspace / ".mcustudio" / "embeddedskills" / "state" / "probe-rs.json"
        self.real_run_command = probe_rs_exec.run_command

    def tearDown(self):
        self.temp.cleanup()

    def main_argv(self, duration: float = 0.0) -> list[str]:
        return ["probe_rs_exec.py", "attach", "--chip", "STM32F407VGTx",
                "--workspace", str(self.workspace), "--json",
                *(["--duration", str(duration)] if duration else [])]

    def invoke(self, argv: list[str]) -> tuple[int, dict]:
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            try:
                probe_rs_exec.main()
                code = 0
            except SystemExit as exc:
                code = exc.code if isinstance(exc.code, int) else 1
        return code, json.loads(output.getvalue())

    def run_main(self, *, process: list[str], duration: float = 0.0) -> tuple[int, dict]:
        def wrapped(action, cmd, duration=0):
            return self.real_run_command(action, process, duration if duration else 0)

        with patch.object(sys, "argv", self.main_argv(duration)), \
                patch.object(probe_rs_exec, "run_command", side_effect=wrapped):
            return self.invoke(self.main_argv(duration))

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

    def test_late_natural_exit_one_exits_nonzero_without_persisting(self):
        process = TimedProcessFixture(returncode=1, stderr="fatal: natural failure")
        with patch.object(sys, "argv", self.main_argv(0.5)), \
                patch.object(probe_rs_exec.subprocess, "Popen", return_value=process):
            code, payload = self.invoke(self.main_argv(0.5))
        self.assertEqual(code, 1)
        self.assertEqual(payload["status"], "error")
        self.assertEqual(payload["error"]["code"], "termination_unconfirmed")
        self.assertEqual(payload["details"]["returncode"], 1)
        self.assertTrue(payload["details"]["termination_requested"])
        self.assertFalse(payload["details"]["terminated"])
        self.assertFalse(self.config_path.exists())
        self.assertFalse(self.state_path.exists())
        self.assertNotIn("artifacts", payload)

    def test_real_deadline_termination_is_unconfirmed_without_persisting(self):
        code, payload = self.run_main(process=child("import time", "time.sleep(30)"), duration=0.2)
        self.assertEqual(code, 1)
        self.assertEqual(payload["status"], "error")
        self.assertEqual(payload["error"]["code"], "termination_unconfirmed")
        self.assertIn(payload["details"]["returncode"], (1, -15))
        self.assertFalse(payload["details"]["terminated"])
        self.assertFalse(self.config_path.exists())
        self.assertFalse(self.state_path.exists())
        self.assertNotIn("artifacts", payload)


if __name__ == "__main__":
    unittest.main()
