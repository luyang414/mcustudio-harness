import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import serial_runtime
import serial_shell


class SerialShellTests(unittest.TestCase):
    def invoke(self, arguments, link=None):
        output = io.StringIO()
        with patch.object(serial_shell, "open_port", return_value=link) as connect:
            with contextlib.redirect_stdout(output):
                code = serial_shell.main(
                    ["--port", "mock", "--baud", "115200", *arguments]
                )
        return code, json.loads(output.getvalue()), connect

    def test_single_command_matches_prompt_across_chunks(self):
        link = Mock(in_waiting=1)
        link.write.side_effect = len
        link.read.side_effect = [b"value\r\n", b"board", b"> "]
        code, result, _ = self.invoke(
            ["--prompt", "board> ", "--newline", "crlf", "run", "get"], link
        )
        self.assertEqual(code, 0)
        self.assertEqual(result["results"][0]["response"], "value\r\nboard> ")
        link.write.assert_called_once_with(b"get\r\n")
        link.close.assert_called_once()

    def test_batch_stops_at_first_incomplete_response(self):
        link = Mock(in_waiting=1)
        link.write.side_effect = len
        link.read.side_effect = [b"ok> ", b"abcde", b"fghij"]
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "commands.txt"
            path.write_text("# comment\nfirst\nsecond\nthird\n", encoding="utf-8")
            code, result, _ = self.invoke(
                ["--prompt", "ok> ", "--max-bytes", "10", "batch", str(path)], link
            )
        self.assertEqual(code, 1)
        self.assertEqual(
            [entry["completion"] for entry in result["results"]],
            ["prompt", "response_limit"],
        )
        self.assertEqual(
            [call.args for call in link.write.call_args_list],
            [(b"first\n",), (b"second\n",)],
        )
        link.close.assert_called_once()

    def test_validates_entire_batch_before_opening(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "commands.txt"
            path.write_text("first\nnon-ascii \N{SNOWMAN}\n", encoding="utf-8")
            code, result, connect = self.invoke(
                ["--encoding", "ascii", "batch", str(path)]
            )
        self.assertEqual(code, 2)
        self.assertEqual(result["status"], "error")
        connect.assert_not_called()

    def test_silence_times_out_without_repeating_command(self):
        link = Mock(in_waiting=0)
        link.write.side_effect = len
        link.read.return_value = b""
        with patch.object(
            serial_shell.time, "monotonic", side_effect=[0, 0, 0.05, 0.1]
        ):
            code, result, _ = self.invoke(
                ["--timeout", "0.1", "--idle", "0.05", "run", "status"], link
            )
        self.assertEqual(code, 1)
        self.assertEqual(result["results"][0]["completion"], "timeout")
        link.write.assert_called_once_with(b"status\n")
        link.close.assert_called_once()


class SerialConfigTests(unittest.TestCase):
    def resolve_with_ports(self, ports):
        with tempfile.TemporaryDirectory() as root:
            with (
                patch.object(serial_runtime, "load_local_config", return_value={}),
                patch.object(serial_runtime, "load_project_config", return_value={}),
                patch.object(serial_runtime, "load_workspace_state", return_value={}),
                patch.object(
                    serial_runtime,
                    "scan_serial_ports",
                    return_value=(ports, None),
                ),
                patch.object(serial_runtime, "save_project_config") as save,
            ):
                config, detail = serial_runtime.get_serial_config(workspace=root)
        return config, detail, save

    def test_multiple_ports_prefers_usb_ttl_adapter(self):
        config, sources, save = self.resolve_with_ports(
            [
                {"port": "COM7", "chip": "", "description": "DAPLink VCP"},
                {"port": "COM11", "chip": "CH340", "description": "USB-SERIAL CH340"},
            ]
        )
        self.assertEqual(config["port"], "COM11")
        self.assertEqual(sources["port"], "auto_scan_preferred")
        save.assert_called_once()

    def test_multiple_usb_ttl_adapters_still_require_selection(self):
        config, error, save = self.resolve_with_ports(
            [
                {"port": "COM5", "chip": "CH340", "description": ""},
                {"port": "COM9", "chip": "CP2102", "description": ""},
            ]
        )
        self.assertIsNone(config)
        self.assertTrue(error["need_selection"])
        save.assert_not_called()


if __name__ == "__main__":
    unittest.main()
