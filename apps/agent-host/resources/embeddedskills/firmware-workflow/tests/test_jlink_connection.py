import contextlib
import io
import json
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

WORKFLOW = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKFLOW / "scripts"))
sys.path.insert(0, str(WORKFLOW.parent / "jlink" / "scripts"))
import jlink_exec
import jlink_gdb
import jlink_rtt
import workflow


class JLinkConnectionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.workspace = Path(temp.name).resolve()
        self.settings = self.workspace / ".mcustudio" / "embeddedskills" / "config.json"
        self.settings.parent.mkdir(parents=True)
        self.local = self.workspace / "local.json"
        self.elf = self.workspace / "demo.elf"
        self.elf.touch()
        self.local.write_text(json.dumps({
            "serial_no": "222", "gdb_port": 24222, "rtt_telnet_port": 19222,
        }), encoding="utf-8")
        self.configure(serial_no=111, gdb_port=24111, rtt_telnet_port=19111)

    def configure(self, **settings):
        self.settings.write_text(json.dumps({
            "jlink": {"device": "fixture", **settings},
            "workflow": {"jlink": {"device": "fixture", "serial_no": "999"}},
        }), encoding="utf-8")

    def plan(self, stage, *flags):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = workflow.main(["plan", "--workspace", str(self.workspace),
                                  f"--{stage}-backend", "jlink", "--elf", str(self.elf), *flags])
        result = json.loads(output.getvalue())
        self.assertEqual(code, 0, result)
        return next(step for step in result["details"]["steps"] if step["stage"] == stage)

    def cli(self, module, args, *, succeeds=True):
        output = io.StringIO()
        defaults = [] if "--workspace" in args else ["--workspace", str(self.workspace), "--json"]
        with patch.object(sys, "argv", [module.__name__, *args, *defaults]), contextlib.redirect_stdout(output):
            if succeeds:
                module.main()
            else:
                with self.assertRaises(SystemExit) as aborted:
                    module.main()
                self.assertEqual(aborted.exception.code, 1)
        return [json.loads(line) for line in output.getvalue().splitlines()] if (
            succeeds and module is jlink_rtt
        ) else json.loads(output.getvalue())

    def test_commander_prioritizes_cli_then_project_then_local_and_state(self):
        config = {"serial_no": "222"}
        state = {"last_flash": {"serial_no": "444"}}
        with patch.object(jlink_exec, "load_local_config", return_value=config), \
                patch.object(jlink_exec, "load_workspace_state", return_value=state), \
                patch.object(jlink_exec.subprocess, "run", return_value=subprocess.CompletedProcess(
                    [], 0, "S/N: 111\n", "")) as native:
            def check(extra, serial, source):
                result = self.cli(jlink_exec, ["info", "--exe", sys.executable, *extra])
                argv = native.call_args.args[0]
                self.assertEqual(argv[argv.index("-SelectEmuBySN") + 1], serial)
                self.assertEqual(result["details"]["parameter_sources"]["serial_no"], source)

            check([], "111", "project_config:serial_no")
            check(["--serial-no", "333"], "333", "cli")
            self.assertEqual(json.loads(self.settings.read_text())["jlink"]["serial_no"], 111)
            self.configure()
            check([], "999", "project_config:workflow.jlink.serial_no")
            self.settings.write_text('{"jlink":{"device":"fixture"}}', encoding="utf-8")
            check([], "222", "config:serial_no")
            config.clear()
            check([], "444", "state:serial_no")

    def test_gdb_keeps_project_port_and_uses_an_allocated_port_for_cli_zero(self):
        args = ["run", "--gdbserver-exe", sys.executable, "--gdb-exe", sys.executable,
                "--config", str(self.local), "--commands", "info registers"]
        with patch.object(workflow.tool_discovery, "load_tool_paths", return_value={
            "jlink_gdb": sys.executable, "gdb": sys.executable,
        }):
            step = self.plan("debug")
            automatic = self.plan("debug", "--gdb-port", "0", "--serial-no", "333")
        planned = step["commands"][0]["argv"]
        self.assertIn("USB=111", planned)
        self.assertEqual(planned[planned.index("-port") + 1], "24111")
        with patch.object(jlink_gdb.subprocess, "Popen", return_value=object()) as native, \
                patch.object(jlink_gdb, "wait_gdbserver_ready", return_value=(True, "")), \
                patch.object(jlink_gdb, "run_gdb_commands", return_value={
                    "status": "ok", "stdout": "pc 0x8000100", "returncode": 0,
                }) as gdb, patch.object(jlink_gdb, "cleanup"), \
                patch.object(jlink_gdb, "find_free_port", return_value=24999) as allocate:
            for options, selected, actual, serial, source in (
                (args, 24111, 24111, "111", "project_config:gdb_port"),
                (["run", *automatic["handoff"]["args"], "--config", str(self.local),
                  "--commands", "info registers"], 0, 24999, "333", "cli"),
            ):
                result = self.cli(jlink_gdb, options)
                argv = native.call_args.args[0]
                self.assertIn(f"USB={serial}", argv)
                self.assertEqual(argv[argv.index("-port") + 1], str(actual))
                self.assertEqual(gdb.call_args.args[2], f"localhost:{actual}")
                self.assertEqual(result["details"]["gdb_port"], actual)
                self.assertEqual(result["details"]["requested_gdb_port"], selected)
                self.assertEqual(result["context"]["parameter_sources"]["gdb_port"], source)
            allocate.assert_called_once()
        self.configure(serial_no=111, gdb_port=0)
        step = self.plan("debug")
        self.assertEqual(step["connection"]["gdb_port"], 0)
        self.assertEqual(step["handoff"]["script"], "scripts/jlink_gdb.py")
        self.assertFalse(step["commands"])

    def test_rtt_does_not_replace_explicit_zero_with_a_fixed_port(self):
        plan = self.plan("observe")
        self.assertEqual(plan["connection"]["rtt_telnet_port"], 19111)
        self.assertEqual(plan["handoff"]["script"], "scripts/jlink_rtt.py")
        args = [*plan["handoff"]["args"], "--gdbserver-exe", sys.executable,
                "--rtt-exe", sys.executable, "--config", str(self.local)]
        proc = SimpleNamespace(stdout=io.StringIO(""), poll=lambda: 0)
        with patch.object(jlink_rtt.subprocess, "Popen", return_value=proc) as native, \
                patch.object(jlink_rtt, "wait_gdbserver_ready", return_value=(True, "")):
            for flags, port, source in (
                ([], 19111, "project_config:rtt_telnet_port"),
                (["--rtt-port", "0"], 0, "cli"),
            ):
                native.reset_mock()
                [receipt] = self.cli(jlink_rtt, [*args, *flags])
                self.assertEqual(receipt["rtt_port"], port)
                self.assertEqual(receipt["parameter_sources"]["rtt_port"], source)
                server, client = [call.args[0] for call in native.call_args_list]
                self.assertIn("USB=111", server)
                for argv in (server, client):
                    if port:
                        self.assertEqual(argv[argv.index("-RTTTelnetPort") + 1], str(port))
                    else:
                        self.assertNotIn("-RTTTelnetPort", argv)
            native.reset_mock()
            self.configure(serial_no=111, rtt_telnet_port=0)
            [receipt] = self.cli(jlink_rtt, args)
            self.assertEqual(receipt["rtt_port"], 0)
            self.assertEqual(receipt["parameter_sources"]["rtt_port"], "project_config:rtt_telnet_port")
            self.assertTrue(all("-RTTTelnetPort" not in call.args[0] for call in native.call_args_list))

    def test_invalid_project_port_stops_before_starting_gdb(self):
        self.configure(gdb_port=False)
        with patch.object(jlink_gdb.subprocess, "Popen") as native:
            result = self.cli(jlink_gdb, ["run", "--gdbserver-exe", sys.executable,
                                        "--gdb-exe", sys.executable, "--commands", "info registers"],
                              succeeds=False)
        native.assert_not_called()
        self.assertIn("project_config:gdb_port", result["error"]["message"])

    def test_preserves_legacy_workflow_rtt_command(self):
        self.settings.write_text(json.dumps({
            "jlink": {"rtt_telnet_port": 0},
            "workflow": {"jlink": {"observe_argv": [sys.executable, "--version"]}},
        }), encoding="utf-8")
        step = self.plan("observe")
        self.assertEqual(step["commands"][0]["argv"], [str(Path(sys.executable).resolve()), "--version"])
        self.assertNotIn("handoff", step)


if __name__ == "__main__":
    unittest.main()
