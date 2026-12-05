import contextlib
import io
import json
import shlex
import sys
import unittest
from pathlib import Path
from unittest.mock import patch


WORKFLOW = Path(__file__).resolve().parents[1]
for provider in ("openocd", "jlink"):
    sys.path.insert(0, str(WORKFLOW.parent / provider / "scripts"))
import jlink_gdb
import openocd_gdb


class GdbSessionsTest(unittest.TestCase):
    def test_documented_launch_reaches_each_wrappers_gdb_call(self):
        guide = (WORKFLOW / "references/gdb-sessions.md").read_text(encoding="utf-8")
        for provider, module, start_method, ready_method, ready, expected in (
            ("openocd", openocd_gdb, "start_openocd_server", "wait_server_ready",
             (True, []), ["monitor reset halt", "load", "monitor reset halt", "info registers pc sp"]),
            ("jlink", jlink_gdb, "start_gdbserver", "wait_gdbserver_ready",
             (True, ""), ["monitor reset", "monitor halt", "load", "monitor reset",
                          "monitor halt", "info registers pc sp"]),
        ):
            with self.subTest(provider=provider):
                line = next(line for line in guide.splitlines()
                            if line.startswith("python -B") and f"<{provider}-dir>" in line)
                args = shlex.split(line)[2:]
                args = [sys.executable if arg in {"<openocd-exe>", "<jlink-gdb-server>", "<gdb-exe>"}
                        else arg for arg in args]
                if provider == "jlink":
                    args[args.index("<probe-serial>")] = "123456789"
                args[args.index("--commands"):args.index("--commands")] = ["--workspace", str(WORKFLOW)]
                output = io.StringIO()
                with contextlib.ExitStack() as stack:
                    stack.enter_context(patch.object(sys, "argv", args))
                    stack.enter_context(contextlib.redirect_stdout(output))
                    project_loader = "load_project_connection" if provider == "jlink" else "load_project_config"
                    stack.enter_context(patch.object(module, project_loader,
                                                     return_value=({}, {}) if provider == "jlink" else {}))
                    for method in ("load_json_file", "load_workspace_state",
                                   "update_state_entry", "save_project_config"):
                        stack.enter_context(patch.object(module, method, return_value={}))
                    stack.enter_context(patch.object(module, "cleanup"))
                    stack.enter_context(patch.object(module, start_method, return_value=(object(), 2331)
                                                     if provider == "jlink" else object()))
                    stack.enter_context(patch.object(module, ready_method, return_value=ready))
                    gdb = stack.enter_context(patch.object(module, "run_gdb_commands", return_value={
                        "status": "ok", "stdout": "pc 0x8000100\nsp 0x20000400", "returncode": 0,
                    }))
                    module.main()
                self.assertEqual(gdb.call_args.args[3], expected)
                self.assertEqual(json.loads(output.getvalue())["details"]["registers"]["pc"], "0x8000100")

    def test_wrapper_crash_report_requests_a_halt(self):
        for module in (openocd_gdb, jlink_gdb):
            commands = module.build_gdb_commands("crash-report")
            self.assertEqual(commands[0], "monitor halt")
            self.assertTrue({"backtrace full", "info registers", "info threads"}.issubset(commands))
            self.assertTrue(all("reset" not in command and command != "load" for command in commands))


if __name__ == "__main__":
    unittest.main()
