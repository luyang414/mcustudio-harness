import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import pyocd_gdb  # noqa: E402
from pyocd_gdb import main  # noqa: E402


def invoke(*argv: str) -> tuple[int, str, str]:
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = main(list(argv))
    return code, out.getvalue(), err.getvalue()


class FakeServer:
    pid = 1234

    def poll(self):
        return None

    def terminate(self):
        pass

    def wait(self, timeout=None):
        return 0


class PyOcdGdbTests(unittest.TestCase):
    def test_run_starts_server_and_parses_breakpoint_and_registers(self):
        with tempfile.TemporaryDirectory() as temp:
            pack = Path(temp) / "device.pack"
            elf = Path(temp) / "app.axf"
            pack.write_bytes(b"pack")
            elf.write_bytes(b"elf")
            with patch.object(
                pyocd_gdb, "start_gdbserver", return_value=FakeServer()
            ) as start:
                with patch.object(pyocd_gdb, "wait_ready", return_value=(True, [])):
                    with patch.object(pyocd_gdb, "stop_server") as stop:
                        with patch.object(
                            pyocd_gdb,
                            "run_gdb_commands",
                            return_value={
                                "status": "ok",
                                "stdout": "Breakpoint 1, main () at main.c:56\n#0  main () at main.c:56\npc 0x8000d9c sp 0x200004e0\n",
                                "stderr": "",
                                "returncode": 0,
                            },
                        ):
                            code, out, _ = invoke(
                                "run",
                                "--pack",
                                str(pack),
                                "--target",
                                "PY32F072xB",
                                "--elf",
                                str(elf),
                                "--gdb-exe",
                                "gdb",
                                "--commands",
                                "break main",
                                "continue",
                                "--json",
                            )
            payload = json.loads(out)
            self.assertEqual(code, 0)
            self.assertEqual(payload["status"], "ok")
            self.assertEqual(payload["details"]["registers"]["pc"], "0x8000d9c")
            self.assertEqual(payload["details"]["frames"][0]["function"], "main")
            self.assertEqual(start.call_args.args[-1], str(elf))
            stop.assert_called_once()

    def test_run_discovers_pack_from_elf_ancestors(self):
        with tempfile.TemporaryDirectory() as temp:
            sdk = Path(temp) / "sdk"
            project = sdk / "Projects" / "demo"
            project.mkdir(parents=True)
            elf = project / "app.axf"
            elf.write_bytes(b"elf")
            pack = sdk / "Packs" / "MDK" / "device.pack"
            pack.parent.mkdir(parents=True)
            pack.write_bytes(b"pack")
            with patch.object(
                pyocd_gdb, "start_gdbserver", return_value=FakeServer()
            ) as start:
                with patch.object(pyocd_gdb, "wait_ready", return_value=(True, [])):
                    with patch.object(pyocd_gdb, "stop_server"):
                        with patch.object(
                            pyocd_gdb,
                            "run_gdb_commands",
                            return_value={
                                "status": "ok",
                                "stdout": "#0  main () at main.c:1\npc 0x8000000 sp 0x20000000\n",
                                "stderr": "",
                                "returncode": 0,
                            },
                        ):
                            code, out, _ = invoke(
                                "run",
                                "--target",
                                "PY32F072xB",
                                "--elf",
                                str(elf),
                                "--gdb-exe",
                                "gdb",
                                "--commands",
                                "break main",
                                "--json",
                            )
            payload = json.loads(out)
            self.assertEqual(code, 0)
            self.assertEqual(start.call_args.args[1], str(pack))

    def test_missing_pack_fails_before_starting_server(self):
        with patch.object(pyocd_gdb, "start_gdbserver") as start:
            code, out, _ = invoke(
                "run",
                "--pack",
                "missing.pack",
                "--target",
                "PY32F072xB",
                "--commands",
                "break main",
                "--json",
            )
        payload = json.loads(out)
        self.assertEqual(code, 1)
        self.assertEqual(payload["error"]["code"], "pack_not_found")
        start.assert_not_called()

    def test_run_requires_commands(self):
        with tempfile.TemporaryDirectory() as temp:
            pack = Path(temp) / "device.pack"
            pack.write_bytes(b"pack")
            with patch.object(pyocd_gdb, "start_gdbserver") as start:
                code, out, _ = invoke(
                    "run",
                    "--pack",
                    str(pack),
                    "--target",
                    "PY32F072xB",
                    "--gdb-exe",
                    "gdb",
                    "--json",
                )
        payload = json.loads(out)
        self.assertEqual(code, 1)
        self.assertEqual(payload["error"]["code"], "invalid_arguments")
        start.assert_not_called()

    def test_crash_report_builds_observational_commands(self):
        commands = pyocd_gdb.build_gdb_commands("crash-report")
        self.assertEqual(
            commands,
            [
                "monitor halt",
                "backtrace full",
                "info registers",
                "frame 0",
                "info locals",
                "info threads",
                "disassemble /m $pc,$pc+32",
            ],
        )


if __name__ == "__main__":
    unittest.main()
